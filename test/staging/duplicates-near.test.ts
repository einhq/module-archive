/**
 * Near findings on staged media (`@archive/staging/duplicates`): a staged picture's look-alikes in
 * the library and in its inbox, found by fingerprint and kept apart from a burst's frames; a
 * recording's, found by chromaprint among those as long; the cascade that makes a look-alike one
 * both ways; the reverse check a library file's fingerprints start; the prints `compute-fingerprint`
 * stores compared once they land; shots a Takeout timed told apart by the camera's own clock, and an
 * animation from its photos; `staging separate`, for one file or for all of them, which a recheck
 * never undoes; the hub guard; the repair of what an older release found (`look-alike-repair`); and reading, resolving and counting the sets (`staging duplicates`, `staging dedupe`),
 * for a folder, a suggested group and files named one by one.
 *
 * The files are invented photos with invented fingerprints: a random direction per scene, and a
 * copy or a burst frame a little or more turned away from it; and invented recordings, their
 * chromaprints pseudo-random values.
 */

import { ALBUMS_ROOT } from '@archive/paths';
import { CHROMAPRINT_MIMETYPE, encodeChromaprint } from '@media/chromaprint';
import type { DuplicateCounts, DuplicateFinding, DuplicatePage, DuplicateResolveResult, DuplicateSeparateResult } from '@archive/media/api';
import type { LookAlikeRepairAnswer, StagingJournalPage, StagingReplaceResult, StagingUndoResult } from '@archive/staging/api';
import { assert, assertEquals } from '@std/assert';
import { MODE_HIDDEN } from '@ein/client';
import { ADMIN_ACCESS, createTestContext, testCommands } from '@ein/testing';
import { startStubEms } from '@ems/testing';
import { makeGroup } from './decisions-fixture.ts';

const fileRoot = await Deno.makeTempDir({ prefix: 'ein-staged-near-' });
const testCtx = createTestContext({ modules: ['archive'], fileRoot });

const INBOX = '/home/admin/staging/files/inbox';
const UPLOAD = `${INBOX}/upload-2026-10-01`;
const LAKE = `${ALBUMS_ROOT}/lake`;
const DIMENSIONS = 64;

/** A seeded generator, so every run invents the same fingerprints. */
const random = (() => {
  let seed = 7;
  return () => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    return seed / 2_147_483_648 - 0.5;
  };
})();

const unit = (vector: number[]) => {
  const norm = Math.hypot(...vector);
  return vector.map((value) => value / norm);
};

/** A scene: a random direction. */
const scene = () => unit(Array.from({ length: DIMENSIONS }, random));

/** A fingerprint `similarity` alike to `base`: turned away from it towards a random direction. */
const alike = (base: number[], similarity: number) => {
  const noise = scene();
  const dot = noise.reduce((sum, value, i) => sum + value * base[i], 0);
  const orthogonal = unit(noise.map((value, i) => value - dot * base[i]));
  return base.map((value, i) => similarity * value + Math.sqrt(1 - similarity * similarity) * orthogonal[i]);
};

/** Pseudo-random uint32s (xorshift32), standing in for a recording's chromaprint. */
const sequence = (seed: number, length: number): number[] => {
  let x = seed;
  return Array.from({ length }, () => {
    x ^= x << 13;
    x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5;
    return (x >>>= 0);
  });
};

/** A finding without the time it was computed at, for comparing. */
const timeless = (finding: DuplicateFinding | undefined) => {
  if (!finding) return undefined;
  const { at: _at, ...rest } = finding;
  return rest;
};

let checksum = 0;

Deno.test({ name: 'staged near findings', sanitizeResources: false, sanitizeOps: false }, async (t) => {
  const { vfs } = await testCtx.setup();
  const client = await testCtx.server.createShellClient();
  const cmd = testCommands(client);

  const idOf = async (path: string) => (await vfs.get(ADMIN_ACCESS, path)).id;
  const finding = async (path: string) => (await vfs.get(ADMIN_ACCESS, path)).attrs.duplicate as DuplicateFinding | undefined;
  const fingerprint = async (path: string, vector: number[]) => {
    await cmd.shouldSucceed(`mkdir -p ${path}/metadata`);
    await cmd.shouldSucceed(`mknode -t embedding ${path}/metadata/sscd-image --as embeddingType=sscd-image --an capacity=${DIMENSIONS}`);
    const handle = await vfs.open(ADMIN_ACCESS, `${path}/metadata/sscd-image`, { mode: 'w' });
    try {
      await handle.write(new TextEncoder().encode(JSON.stringify(vector)));
    } finally {
      await handle.close();
    }
    await vfs.update(ADMIN_ACCESS, path, { attrs: { fingerprintedAt: new Date().toISOString().replace(/\.\d+Z$/, 'Z') } });
  };
  /** An invented photo at `path`, its own bytes, fingerprinted with `vector` unless it is null. */
  const photo = async (path: string, vector: number[] | null, attrs: Record<string, unknown> = {}) => {
    const slash = path.lastIndexOf('/');
    await cmd.shouldSucceed(`mkdir -p ${path.slice(0, slash)}`);
    await vfs.createTree(ADMIN_ACCESS, path.slice(0, slash), [{
      type: 'file',
      name: path.slice(slash + 1),
      props: { uid: 0, gid: 0, mode: 0o640 },
      attrs: {
        mimetype: 'image/jpeg',
        size: 2_000_000,
        sha256: (++checksum).toString(16).padStart(64, '0'),
        width: 4000,
        height: 3000,
        takenAtUtc: '2021-07-04T10:15:30Z',
        takenAtSource: 'camera',
        cameraPath: '/cameras/camera-a',
        ...attrs,
      },
    }]);
    if (vector) await fingerprint(path, vector);
    return path;
  };
  /** An invented recording at `path`, its own bytes, `duration` seconds long, with `print` as its chromaprint. */
  const recording = async (path: string, print: number[], duration: number) => {
    const slash = path.lastIndexOf('/');
    await cmd.shouldSucceed(`mkdir -p ${path.slice(0, slash)}`);
    await vfs.createTree(ADMIN_ACCESS, path.slice(0, slash), [{
      type: 'file',
      name: path.slice(slash + 1),
      props: { uid: 0, gid: 0, mode: 0o640 },
      attrs: { mimetype: 'audio/mp4', size: 300_000, sha256: (++checksum).toString(16).padStart(64, '0'), duration },
    }]);
    await cmd.shouldSucceed(`mkdir -p ${path}/metadata && mknode -t file ${path}/metadata/chromaprint --as mimetype=${CHROMAPRINT_MIMETYPE}`);
    const handle = await vfs.open(ADMIN_ACCESS, `${path}/metadata/chromaprint`, { mode: 'w' });
    try {
      await handle.write(encodeChromaprint(print));
    } finally {
      await handle.close();
    }
    await vfs.update(ADMIN_ACCESS, path, { attrs: { fingerprintedAt: new Date().toISOString().replace(/\.\d+Z$/, 'Z') } });
    return path;
  };
  /** What `exif-extract` read from the file at `path`: its camera's clock, `HH:MM:SS` on the day the photos here are from, and raw tags. */
  const exif = async (path: string, clock: string | null, raw: Record<string, unknown> = {}) => {
    const [hour, minute, second] = (clock ?? '').split(':');
    await vfs.createTree(ADMIN_ACCESS, `${path}/metadata`, [{
      type: 'exif',
      name: 'exif',
      attrs: { when: clock ? { device: { year: '2021', month: '07', day: '04', hour, minute, second } } : {}, raw },
    }]);
  };
  const record = (...paths: string[]) => cmd.shouldSucceed(`duplicates --record ${paths.join(' ')}`);
  const peersOf = async (path: string) => (await finding(path))?.peers?.map((peer) => peer.id) ?? [];

  try {
    // Recording runs as the pipeline does, seeing hidden media, to leave it out.
    await cmd.shouldSucceed('hidden on --password=admin && staging init');
    await cmd.shouldSucceed(`mkdir -p ${ALBUMS_ROOT} && mknode -t album ${LAKE} --as name=Lake && chmod 755 ${ALBUMS_ROOT} ${LAKE}`);

    const lake = scene();
    const library = await photo(`${LAKE}/IMG_0001.jpg`, lake);
    const smaller = await photo(`${UPLOAD}/IMG_0001-small.jpg`, alike(lake, 0.97), { width: 2000, height: 1500, size: 400_000 });
    const pier = scene();
    const first = await photo(`${UPLOAD}/IMG_0100.jpg`, pier);
    const second = await photo(`${UPLOAD}/IMG_0101.jpg`, alike(pier, 0.98));
    const later = await photo(`${UPLOAD}/IMG_0102.jpg`, alike(pier, 0.99), { takenAtUtc: '2021-07-04T10:15:33Z' });

    await t.step('a downscaled re-encode of a library photo is near it; a burst of distinct shots is not', async () => {
      await record(UPLOAD);
      assertEquals(timeless(await finding(smaller)), {
        inbox: 'admin',
        sha256: (await vfs.get(ADMIN_ACCESS, smaller)).attrs.sha256 as string,
        kind: 'near',
        where: 'library',
        peers: [{ id: await idOf(library), method: 'sscd', score: 0.97 }],
      });
      // One size and one second, with nothing to say they are one capture: two frames of a burst.
      assertEquals([(await finding(first))?.kind, (await finding(second))?.kind], [undefined, undefined]);
      // Three seconds on, by the camera's clock: another shot, however alike.
      assertEquals((await finding(later))?.kind, undefined);
      assertEquals((await vfs.get(ADMIN_ACCESS, library)).attrs.duplicate, undefined, 'a library file never carries a finding');
    });

    const bay = scene();
    const a = await photo(`${UPLOAD}/IMG_0200.jpg`, bay, { takenAtSource: 'name' });
    const b = await photo(`${UPLOAD}/IMG_0201.jpg`, null, { takenAtSource: 'name', width: 1600, height: 1200 });

    await t.step('the cascade makes a look-alike one both ways when only one side finds the other', async () => {
      await record(a, b);
      assertEquals(await peersOf(a), [], 'its look-alike had no fingerprint yet');
      await fingerprint(b, alike(bay, 0.96));
      await record(b);
      assertEquals(await peersOf(b), [await idOf(a)]);
      assertEquals(await peersOf(a), [await idOf(b)], 'checked again with the one that found it');
      assertEquals((await finding(a))?.where, 'inbox');
    });

    await t.step('a look-alike made hidden is listed by none: staged or in the library, until it is not', async () => {
      await vfs.update(ADMIN_ACCESS, b, { props: { mode: 0o700 | MODE_HIDDEN } });
      await record(b);
      assertEquals(await peersOf(a), [], 'checked again with the one made hidden');
      await vfs.update(ADMIN_ACCESS, b, { props: { mode: 0o640 } });
      await record(b);
      assertEquals(await peersOf(a), [await idOf(b)]);

      await vfs.update(ADMIN_ACCESS, library, { props: { mode: 0o700 | MODE_HIDDEN } });
      await record(library);
      assertEquals((await finding(smaller))?.kind, undefined);
      await vfs.update(ADMIN_ACCESS, library, { props: { mode: 0o644 } });
      await record(library);
      assertEquals(await peersOf(smaller), [await idOf(library)]);
    });

    await t.step('a library file fingerprinted after its staged look-alike rechecks it', async () => {
      const harbour = scene();
      const staged = await photo(`${UPLOAD}/IMG_0300.jpg`, alike(harbour, 0.96), { width: 1024, height: 768, takenAtSource: 'name' });
      await record(staged);
      assertEquals((await finding(staged))?.kind, undefined);
      const filed = await photo(`${LAKE}/IMG_0300.jpg`, harbour, { takenAtSource: 'name' });
      const answer = await client.execJson<{ recorded: number }>(`duplicates --record ${filed}`);
      assertEquals(answer.recorded, 1, 'the library file counts as recorded: its look-alike was');
      assertEquals([(await finding(staged))?.kind, (await finding(staged))?.where, await peersOf(staged)], ['near', 'library', [await idOf(filed)]]);
    });

    await t.step('separate keeps two look-alikes apart on both sides, through any recheck, until undone', async () => {
      const answer = await client.execJson<DuplicateSeparateResult>(`staging separate ${a} ${b}`);
      assertEquals(answer, { ok: true, pairs: 1, undone: false });
      assertEquals((await vfs.get(ADMIN_ACCESS, a)).attrs.duplicateDecision, { separate: [await idOf(b)] });
      assertEquals((await vfs.get(ADMIN_ACCESS, b)).attrs.duplicateDecision, { separate: [await idOf(a)] });
      assertEquals([await peersOf(a), await peersOf(b)], [[], []]);
      await record(a, b);
      assertEquals([await peersOf(a), await peersOf(b)], [[], []], 'a recheck never pairs them again');
      await client.execJson<DuplicateSeparateResult>(`staging separate ${a} ${b} --off`);
      assertEquals((await vfs.get(ADMIN_ACCESS, a)).attrs.duplicateDecision, undefined);
      assertEquals([await peersOf(a), await peersOf(b)], [[await idOf(b)], [await idOf(a)]]);
      // Byte twins are copies, whatever a person says.
      const twin = await photo(`${UPLOAD}/IMG_0200-copy.jpg`, null, { sha256: (await vfs.get(ADMIN_ACCESS, a)).attrs.sha256 });
      assert(!(await client.exec(`staging separate ${a} ${twin}`)).success);
      await cmd.shouldSucceed(`rm ${twin}`);
      await record(a);
    });

    await t.step('a chain A~B~C reads as one set at its smallest id; the rest shows once that is resolved', async () => {
      const page = await client.execJson<DuplicatePage>(`staging duplicates inbox --near --where inbox`);
      assertEquals(page.sets.map((set) => set.key), [`near:${await idOf(a)}`]);
      const [set] = page.sets;
      assertEquals([set.keep, set.discard, set.reasons[0].rule, set.bulk, set.blocked], [await idOf(a), [await idOf(b)], 'pixels', false, 'needs-review']);
      assertEquals(set.staged.find((member) => member.id === set.discard[0])?.score, 0.96);
    });

    await t.step('reading copies of library photos: the library file is kept, and a smaller staged one resolves unasked', async () => {
      const page = await client.execJson<DuplicatePage>(`staging duplicates inbox --near --where library`);
      const key = `near:${await idOf(smaller)}`;
      const set = page.sets.find((each) => each.key === key)!;
      assertEquals([set.keep, set.discard, set.reasons[0].rule, set.bulk, set.flags], [await idOf(library), [await idOf(smaller)], 'library', true, []]);
      assertEquals(set.existing.map((member) => member.path), [library]);
      // Equal pixels against the library: for a person to look at.
      const same = await photo(`${UPLOAD}/IMG_0400.jpg`, null, { takenAtSource: 'name' });
      const field = await photo(`${LAKE}/IMG_0400.jpg`, null, { takenAtSource: 'name' });
      const meadow = scene();
      await fingerprint(field, meadow);
      await fingerprint(same, alike(meadow, 0.97));
      await record(same);
      const sameKey = `near:${await idOf(same)}`;
      const equal = (await client.execJson<DuplicatePage>(`staging duplicates inbox --near --where library`)).sets.find((each) => each.key === sameKey)!;
      assertEquals([equal.bulk, equal.blocked], [false, 'needs-review']);
      // Compressed again at its size, under its name and in its second: a lesser version, so unasked.
      const pond = scene();
      const shore = await photo(`${LAKE}/IMG_0500.jpg`, pond);
      const recompressed = await photo(`${UPLOAD}/IMG_0500.jpg`, alike(pond, 0.98), { size: 700_000 });
      await record(recompressed);
      const lesserKey = `near:${await idOf(recompressed)}`;
      const lesser = (await client.execJson<DuplicatePage>(`staging duplicates inbox --near --where library`)).sets.find((each) => each.key === lesserKey)!;
      assertEquals([lesser.keep, lesser.bulk, lesser.flags], [await idOf(shore), true, []]);
      assertEquals((await finding(recompressed))?.peers?.[0].capture, true);
      const counts = await client.execJson<DuplicateCounts>('staging duplicates inbox --counts');
      assertEquals(counts.near, { library: 4, inbox: 2 });
      const applied = await client.execJson<DuplicateResolveResult>('staging dedupe inbox --apply --near --where library --dry-run');
      assertEquals([applied.resolved, applied.discarded, applied.skipped.map((skip) => skip.reason).sort()], [3, 3, ['needs-review']]);
    });

    await t.step("shots a Takeout had a say in the time of are told apart by the camera's own clock", async () => {
      const cape = scene();
      const timed = (utc: string) => ({ takenAtSource: 'sidecar', takenAtUtc: utc });
      const one = await photo(`${UPLOAD}/IMG_0800.jpg`, cape, timed('2021-07-04T10:20:00Z'));
      const next = await photo(`${UPLOAD}/IMG_0801.jpg`, alike(cape, 0.98), timed('2021-07-04T10:20:20Z'));
      const sent = await photo(`${UPLOAD}/IMG-WA0001.jpg`, alike(cape, 0.99), { takenAtSource: undefined, takenAtUtc: undefined, width: 1600, height: 1200 });
      await exif(one, '12:20:00');
      await exif(next, '12:20:20');
      await record(one, next);
      assertEquals(
        [await peersOf(one), await peersOf(next)],
        [[await idOf(sent)], [await idOf(sent)]],
        'twenty seconds apart; what a messenger sent, with no time, could be of either',
      );
      await cmd.shouldSucceed(`rm -r ${one} ${next} ${sent}`);
    });

    await t.step('an animation is not alike the photos it was made of', async () => {
      const dance = scene();
      const still = await photo(`${UPLOAD}/IMG_0810.jpg`, dance);
      const small = { mimetype: 'image/gif', width: 1000, height: 750, takenAtSource: undefined, takenAtUtc: undefined };
      const animation = await photo(`${UPLOAD}/IMG_0810-ANIMATION.gif`, alike(dance, 0.98), small);
      await exif(animation, null, { FrameCount: 6 });
      const saved = await photo(`${UPLOAD}/IMG_0810-still.gif`, alike(dance, 0.98), small);
      await exif(saved, null);
      await record(still, animation, saved);
      assertEquals([await peersOf(animation), await peersOf(saved)], [[], [await idOf(still)]]);
      await cmd.shouldSucceed(`rm -r ${still} ${animation} ${saved}`);
    });

    await t.step('keep all: no two of a set are the same picture, by one call, and one undoes it', async () => {
      const fair = scene();
      const none = { takenAtSource: 'name' };
      const large = await photo(`${UPLOAD}/fair/IMG_1.jpg`, fair, none);
      const middle = await photo(`${UPLOAD}/fair/IMG_2.jpg`, alike(fair, 0.99), { ...none, width: 2000, height: 1500 });
      const little = await photo(`${UPLOAD}/fair/IMG_3.jpg`, alike(fair, 0.99), { ...none, width: 1000, height: 750 });
      const kept = await photo(`${LAKE}/IMG_0900.jpg`, alike(fair, 0.99), { ...none, width: 8000, height: 6000 });
      const files = [large, middle, little];
      await record(...files);
      const read = async () => (await client.execJson<DuplicatePage>(`staging duplicates ${UPLOAD}/fair --near`)).sets;
      const [set, ...more] = await read();
      assertEquals([more.length, set.staged.length, set.existing.map((member) => member.path)], [0, 3, [kept]], 'one set');
      const answer = await client.execJson<DuplicateSeparateResult>(`staging separate --mutual ${files.join(' ')} ${kept}`);
      assertEquals(answer, { ok: true, pairs: 6, undone: false });
      assertEquals([await read(), await Promise.all(files.map(peersOf))], [[], [[], [], []]]);
      await client.execJson<DuplicateSeparateResult>(`staging separate --mutual ${files.join(' ')} ${kept} --off`);
      assertEquals((await read()).map((each) => each.key), [set.key]);
      await cmd.shouldSucceed(`rm -r ${files.join(' ')} ${kept}`);
    });

    await t.step('two shots that one small version resembles are one set, and neither goes for the other', async () => {
      const gate = scene();
      const none = { takenAtSource: undefined, takenAtUtc: undefined };
      const one = await photo(`${UPLOAD}/gate/IMG_1.jpg`, gate, { takenAtUtc: '2021-07-04T11:00:00Z' });
      const two = await photo(`${UPLOAD}/gate/IMG_2.jpg`, alike(gate, 0.98), { takenAtUtc: '2021-07-04T11:00:05Z' });
      const sent = await photo(`${UPLOAD}/gate/IMG_3.jpg`, alike(gate, 0.99), { ...none, width: 1600, height: 1200 });
      await record(one, two, sent);
      const { sets } = await client.execJson<DuplicatePage>(`staging duplicates ${UPLOAD}/gate --near`);
      assertEquals(sets.map((set) => [set.staged.length, set.discard, set.flags, set.bulk]), [[3, [await idOf(sent)], ['several-originals'], false]]);
      await cmd.shouldSucceed(`rm -r ${one} ${two} ${sent}`);
    });

    await t.step('look-alike-repair takes back what an older release found, and leaves the rest', async () => {
      const dock = scene();
      const one = await photo(`${UPLOAD}/dock/IMG_1.jpg`, dock, { takenAtSource: 'sidecar', takenAtUtc: '2021-07-04T12:00:00Z' });
      const two = await photo(`${UPLOAD}/dock/IMG_2.jpg`, alike(dock, 0.98), { takenAtSource: 'sidecar', takenAtUtc: '2021-07-04T12:00:09Z' });
      await exif(one, '14:00:00');
      await exif(two, '14:00:09');
      const older = async (path: string, more: Partial<DuplicateFinding>) => {
        const { sha256 } = (await vfs.get(ADMIN_ACCESS, path)).attrs as { sha256: string };
        await vfs.update(ADMIN_ACCESS, path, { attrs: { duplicate: { inbox: 'admin', sha256, at: new Date().toISOString(), ...more } } });
      };
      await older(one, { kind: 'near', where: 'inbox', peers: [{ id: await idOf(two), method: 'sscd', score: 0.98 }] });
      await older(two, { kind: 'near', where: 'inbox', peers: [{ id: await idOf(one), method: 'sscd', score: 0.98 }] });
      // One called alike to too many by the older rules, though it is a version of one library photo.
      const pine = scene();
      const filed = await photo(`${LAKE}/IMG_0910.jpg`, pine, { takenAtSource: 'name' });
      const hub = await photo(`${UPLOAD}/dock/IMG_3.jpg`, alike(pine, 0.98), { takenAtSource: 'name', width: 2000, height: 1500 });
      await older(hub, { hub: 'many' });

      const before = await finding(smaller);
      const dry = await client.execJson<LookAlikeRepairAnswer>('look-alike-repair');
      assertEquals([dry.changed, dry.failed, dry.complete, dry.applied], [3, 0, true, false]);
      assertEquals([(await finding(one))?.kind, (await finding(hub))?.hub], ['near', 'many'], 'a dry run writes nothing');
      const applied = await client.execJson<LookAlikeRepairAnswer>('look-alike-repair --apply');
      assertEquals([applied.checked, applied.changed, applied.failed], [dry.checked, 3, 0]);
      assertEquals([(await finding(one))?.kind, (await finding(two))?.kind, await peersOf(hub)], [undefined, undefined, [await idOf(filed)]]);
      assertEquals(await finding(smaller), before, 'a finding that holds is not written again');
      assertEquals((await client.execJson<LookAlikeRepairAnswer>('look-alike-repair --apply')).changed, 0, 'run again, it finds nothing to do');
      await cmd.shouldSucceed(`rm -r ${one} ${two} ${hub} ${filed}`);
    });

    await t.step('staged files named one by one read the sets they belong to, in the whole inbox', async () => {
      const copy = await photo(`${UPLOAD}/IMG_0001-copy.jpg`, null, { sha256: (await vfs.get(ADMIN_ACCESS, library)).attrs.sha256 });
      await record(copy);
      const page = await client.execJson<DuplicatePage>(`staging duplicates ${copy} ${smaller} ${first}`);
      assertEquals(page.scope, '/home/admin/staging/files');
      assertEquals(page.cursor, null);
      assertEquals(page.sets.map((set) => set.key).sort(), [`exact:${await idOf(library)}`, `near:${await idOf(smaller)}`].sort());
      assertEquals((await client.execJson<DuplicatePage>(`staging duplicates ${first}`)).sets, [], 'a file with no copy and no look-alike is in no set');
      assert(!(await client.exec(`staging duplicates ${library}`)).success, 'a library file is not staged');
      assert(!(await client.exec(`staging duplicates ${copy} ${smaller} --limit 5`)).success, 'files are read whole');
      await cmd.shouldSucceed(`rm ${copy}`);
    });

    await t.step('a suggested group reads the sets of its members; a set resolved keeps the one chosen', async () => {
      const group = '/home/admin/staging/albums/inbox/2021-07-04';
      await makeGroup(vfs, group, 'Bay', [a, b, smaller], { uid: 0, gid: 0 });
      const page = await client.execJson<DuplicatePage>(`staging duplicates ${group}`);
      assertEquals(page.cursor, null);
      assertEquals(page.sets.map((set) => set.key).sort(), [`near:${await idOf(a)}`, `near:${await idOf(smaller)}`].sort());
      const resolved = await client.execJson<DuplicateResolveResult>(`staging dedupe ${group} near:${await idOf(a)} --keep ${await idOf(b)}`);
      assertEquals([resolved.resolved, resolved.discarded], [1, 1]);
      const { entries } = await client.execJson<StagingJournalPage>('staging journal inbox --action dedupe');
      assertEquals(entries[0].summary, '1 look-alike of 1 photo removed', 'a look-alike is not called a copy');
      assert(!(await vfs.exists(ADMIN_ACCESS, a)), 'the file not kept went to the trash');
      assertEquals(await peersOf(b), [], 'its look-alike in the trash is no longer named');
      assertEquals((await client.execJson<DuplicatePage>(`staging duplicates ${group}`)).sets.map((set) => set.key), [`near:${await idOf(smaller)}`]);
    });

    await t.step('a staged photo that takes a small library one’s place is the one the others are versions of', async () => {
      const cove = scene();
      const [tiny, half] = [{ width: 800, height: 600 }, { width: 2000, height: 1500 }];
      const kept = await photo(`${LAKE}/IMG_0800.jpg`, cove, tiny);
      const other = await photo(`${LAKE}/IMG_0801.jpg`, alike(cove, 0.985), tiny);
      const best = await photo(`${UPLOAD}/cove/IMG_0800.jpg`, alike(cove, 0.99));
      const more = await Promise.all(['IMG_0800-1.jpg', 'IMG_0800-2.jpg'].map((name) => photo(`${UPLOAD}/cove/${name}`, alike(cove, 0.98), half)));
      await record(best, ...more);
      const read = async () => (await client.execJson<DuplicatePage>(`staging duplicates ${UPLOAD}/cove --near`)).sets;
      const [before] = await read();
      assertEquals([before.where, before.existing.map((member) => member.replaceable), before.flags.includes('staged-larger')], ['library', [true, true], true]);

      const [bestId, ids] = [await idOf(best), await Promise.all(more.map(idOf))];
      const entries = [(await client.execJson<StagingReplaceResult>(`staging replace ${kept} ${best}`)).journal];
      // Alike to the one that is in the library now, and not to each other.
      for (const id of ids) {
        const result = await client.execJson<DuplicateResolveResult>(`staging dedupe inbox near:${id} --keep ${bestId}`);
        assertEquals([result.resolved, result.discarded, result.skipped], [1, 1, []]);
        entries.unshift(result.journal);
      }
      assertEquals([await idOf(kept), await vfs.exists(ADMIN_ACCESS, other), await read()], [bestId, true, []]);

      const undone = await client.execJson<StagingUndoResult>(`staging undo ${entries.join(' ')}`);
      assertEquals([undone.failed, undone.restoredFiles, await idOf(best), await Promise.all(more.map(idOf))], [[], 3, bestId, ids]);
      const [again] = await read();
      assertEquals([again.key, again.keep, again.discard.sort()], [before.key, before.keep, before.discard.sort()]);
      await cmd.shouldSucceed(`rm -r ${kept} ${other} ${best} ${more.join(' ')}`);
    });

    await t.step('a picture alike to thirty files or more is a hub, alike to none', async () => {
      const chart = scene();
      for (let i = 0; i < 30; i++) await photo(`${LAKE}/chart/IMG_${1000 + i}.jpg`, alike(chart, 0.98), { takenAtSource: 'name' });
      const staged = await photo(`${UPLOAD}/IMG_1500.jpg`, chart, { takenAtSource: 'name' });
      await record(staged);
      assertEquals([(await finding(staged))?.kind, (await finding(staged))?.hub, (await finding(staged))?.peers], [undefined, 'many', undefined]);
    });

    await t.step('a staged recording is near a library one as long whose chromaprint matches; not one as long that does not, nor one far longer', async () => {
      const memo = sequence(7, 300);
      const kept = await recording(`${LAKE}/memo.m4a`, memo, 37.2);
      // Re-encoded: the same sound with bit noise throughout.
      const reencoded = await recording(`${UPLOAD}/memo.m4a`, memo.map((value, i) => (i % 4 === 0 ? (value ^ 3) >>> 0 : value)), 37.0);
      const other = await recording(`${UPLOAD}/other.m4a`, sequence(13, 300), 37.2);
      const longer = await recording(`${UPLOAD}/longer.m4a`, [...memo, ...sequence(21, 300)], 74.4);
      await record(reencoded, other, longer);
      const found = await finding(reencoded);
      assertEquals([found?.kind, found?.where, found?.peers?.map((peer) => [peer.id, peer.method])], ['near', 'library', [[await idOf(kept), 'chromaprint']]]);
      assert((found?.peers?.[0].score ?? 0) > 0.9);
      assertEquals([(await finding(other))?.kind, (await finding(longer))?.kind], [undefined, undefined]);
    });

    await t.step("a staged file's look-alikes are decided from the prints compute-fingerprint stores", async () => {
      const dune = scene();
      const filed = await photo(`${LAKE}/IMG_0600.jpg`, dune, { takenAtSource: 'name' });
      const staged = await photo(`${UPLOAD}/IMG_0600-small.jpg`, null, { takenAtSource: 'name', width: 2000, height: 1500 });
      await record(staged);
      assertEquals((await finding(staged))?.kind, undefined);
      const stub = startStubEms({
        ops: {
          'fingerprint.compute': () => ({
            result: { fingerprints: [{ kind: 'sscd-image', dimension: DIMENSIONS, vector: alike(dune, 0.98), label: 'primary' }] },
            producer: 'sscd_disc_mixup',
          }),
        },
      });
      try {
        await cmd.shouldSucceed(`CFG_EMS_URL=${stub.url} compute-fingerprint ${staged}`);
      } finally {
        await stub.close();
      }
      await record(staged);
      assertEquals([(await finding(staged))?.kind, (await finding(staged))?.where, await peersOf(staged)], ['near', 'library', [await idOf(filed)]]);
    });

    await t.step('discarding an original that looks like a library photo makes its byte copy the original', async () => {
      const reef = scene();
      await photo(`${LAKE}/IMG_0700.jpg`, reef, { takenAtSource: 'name' });
      const original = await photo(`${UPLOAD}/IMG_0700-small.jpg`, alike(reef, 0.97), { takenAtSource: 'name', width: 2000, height: 1500 });
      const copy = await photo(`${UPLOAD}/IMG_0700-small-copy.jpg`, null, { takenAtSource: 'name', sha256: (await vfs.get(ADMIN_ACCESS, original)).attrs.sha256 });
      await record(original, copy);
      assertEquals([(await finding(original))?.kind, (await finding(copy))?.of], ['near', await idOf(original)]);
      await cmd.shouldSucceed(`staging discard ${original}`);
      assertEquals((await finding(copy))?.of, undefined);
      await cmd.shouldSucceed(`rm ${copy}`);
    });

    await t.step('a refresh announces a file whose finding is older than its fingerprints, and counts the fingerprinted', async () => {
      const refresh = await client.execJson<{ examined: number; withPrints: number; emitted: number }>('staging duplicates --refresh --dry-run');
      assertEquals(refresh.emitted, 0, 'every near check was stamped after the prints it compared');
      assertEquals(refresh.withPrints, refresh.examined, 'every staged photo here has fingerprints');
      // Fingerprinted again, after its last check.
      await vfs.update(ADMIN_ACCESS, smaller, { attrs: { fingerprintedAt: '2099-01-01T00:00:00Z' } });
      assertEquals((await client.execJson<{ emitted: number }>('staging duplicates --refresh --dry-run')).emitted, 1);
    });
  } finally {
    await testCtx.teardown();
    await Deno.remove(fileRoot, { recursive: true }).catch(() => {});
  }
});
