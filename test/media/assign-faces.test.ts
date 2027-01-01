/**
 * assign-faces: the incremental path — a detected face either joins the person
 * a similar face already belongs to, or becomes a new unnamed person.
 */

import { PEOPLE_ROOT } from '@archive/paths';
import { MODE_HIDDEN } from '@ein/client';
import { assignFacesForFile } from '@archive/media/face-assign';
import { assertEquals, assertNotEquals } from '@std/assert';
import { ADMIN_ACCESS } from '@ein/testing';
import { createTestContext } from '@ein/testing';

const testCtx = createTestContext({ modules: ['archive'] });

type Result = { facePath: string; personId: string | null; created: boolean; reason: string };
type Summary = { file: string; faces: number; attached: number; created: number; skipped: number; dryRun: boolean; results: Result[] };

const DIM = 64;
const BLOCK = 16;
/** Orthogonal directions (cosine 0) so distinct people never vote on each other. */
const dir = (group: number) => Array.from({ length: DIM }, (_, i) => (Math.floor(i / BLOCK) === group ? 1 : 0));
const near = (base: number[], seed: number) => base.map((v, i) => (v === 1 && i % BLOCK === seed % BLOCK ? v + 0.02 : v));

const ANNA = dir(0);
const BOB = dir(1);
const CARL = dir(2);
const DORA = dir(3);

Deno.test({
  name: 'assign-faces',
  sanitizeResources: false,
  sanitizeOps: false,
}, async (t) => {
  const { vfs } = await testCtx.setup();
  const client = await testCtx.server.createShellClient();

  const attrsOf = (path: string) => vfs.get<{ personId?: string; personSource?: string; assignLocked?: boolean }>(ADMIN_ACCESS, path).then((n) => n.attrs);
  const unknownPeople = async () => {
    try {
      return (await vfs.children(ADMIN_ACCESS, `${PEOPLE_ROOT}/unknown`)).filter((c) => c.node.type === 'person');
    } catch {
      return [];
    }
  };

  /** Dimensions matter: the size gate is in pixels while a faceBox is a fraction. */
  const makeImage = async (image: string, dims: { width: number; height: number; angle?: number } = { width: 1000, height: 1000 }) => {
    await client.exec('mkdir -p /img');
    await client.exec(`echo x > ${image}`);
    await vfs.update(ADMIN_ACCESS, image, { attrs: { mimetype: 'image/jpeg', ...dims } });
    await client.exec(`mkdir -p ${image}/regions`);
    return (await vfs.get(ADMIN_ACCESS, image)).id;
  };

  /** A detection: vector, box and confidence, but no personId yet. `size` is a fraction. */
  const addFace = async (
    image: string,
    name: string,
    vector: number[],
    opts: { confidence?: number; size?: number; sizeY?: number; profile?: boolean } = {},
  ) => {
    const fileId = (await vfs.get(ADMIN_ACCESS, image)).id;
    const path = `${image}/regions/${name}`;
    const side = opts.size ?? 0.12;
    await vfs.create(ADMIN_ACCESS, 'media-region', `${image}/regions`, name, {
      attrs: { fileId, confidence: opts.confidence ?? 0.99, detectedBy: 'retinaface-r34+transface', faceBox: { x: 0, y: 0, width: side, height: opts.sizeY ?? side } },
    });
    await vfs.create(ADMIN_ACCESS, 'embedding', path, 'embedding', { attrs: { embeddingType: opts.profile ? 'face_transface_profile' : 'face_transface', capacity: DIM } });
    const h = await vfs.open(ADMIN_ACCESS, `${path}/embedding`, { mode: 'w' });
    try {
      await h.write(new TextEncoder().encode(JSON.stringify(vector)));
    } finally {
      await h.close();
    }
    return path;
  };

  try {
    await client.exec(`mkdir -p ${PEOPLE_ROOT}`);

    let annaId = '';

    await t.step('a face matching nobody becomes a new unnamed person', async () => {
      await makeImage('/img/1.jpg');
      await addFace('/img/1.jpg', 'face-0', near(ANNA, 0));

      const res = await client.execJson<Summary>('assign-faces /img/1.jpg');
      assertEquals(res.created, 1);
      assertEquals(res.attached, 0);

      const people = await unknownPeople();
      assertEquals(people.length, 1);
      annaId = people[0].node.id;
      assertEquals((people[0].node.attrs as { unnamed?: boolean }).unnamed, true);

      const attrs = await attrsOf('/img/1.jpg/regions/face-0');
      assertEquals(attrs.personId, annaId);
      assertEquals(attrs.personSource, 'auto');
    });

    await t.step('the same person in a later photo joins, no second person', async () => {
      // This is the whole point: recognition compounds as photos arrive.
      await makeImage('/img/2.jpg');
      await addFace('/img/2.jpg', 'face-0', near(ANNA, 3));

      const res = await client.execJson<Summary>('assign-faces /img/2.jpg');
      assertEquals(res.attached, 1);
      assertEquals(res.created, 0);
      assertEquals((await attrsOf('/img/2.jpg/regions/face-0')).personId, annaId);
      assertEquals((await unknownPeople()).length, 1);
    });

    await t.step('a different person becomes their own unnamed person', async () => {
      await makeImage('/img/3.jpg');
      await addFace('/img/3.jpg', 'face-0', near(BOB, 0));

      const res = await client.execJson<Summary>('assign-faces /img/3.jpg');
      assertEquals(res.created, 1);
      assertEquals((await unknownPeople()).length, 2);
      const bob = (await attrsOf('/img/3.jpg/regions/face-0')).personId;
      assertEquals(bob !== annaId, true, 'not confused with the first person');
    });

    await t.step('two similar faces in one photo are not the same person', async () => {
      // Look-alikes in a single frame: whoever they are, they are two people.
      await makeImage('/img/4.jpg');
      await addFace('/img/4.jpg', 'face-0', near(CARL, 0));
      await addFace('/img/4.jpg', 'face-1', near(CARL, 1));

      const res = await client.execJson<Summary>('assign-faces /img/4.jpg');
      assertEquals(res.faces, 2);
      const a = (await attrsOf('/img/4.jpg/regions/face-0')).personId;
      const b = (await attrsOf('/img/4.jpg/regions/face-1')).personId;
      assertEquals(typeof a, 'string');
      assertEquals(typeof b, 'string');
      assertEquals(a === b, false, 'the two faces got different people');
    });

    await t.step('in a video, only faces on screen together are surely two people', async () => {
      await makeImage('/img/v.mp4', { width: 1920, height: 1080 });
      await vfs.update(ADMIN_ACCESS, '/img/v.mp4', { attrs: { mimetype: 'video/mp4' } });
      const seen = (path: string, appearances: [number, number][]) => vfs.update(ADMIN_ACCESS, path, { attrs: { appearances, atSeconds: appearances[0][0] } });
      // Anna at the start and again twenty seconds later, two faces the detector did not join,
      // and a look-alike beside her at the start.
      await seen(await addFace('/img/v.mp4', 'face-0', near(ANNA, 5), { confidence: 0.99 }), [[0, 5]]);
      await seen(await addFace('/img/v.mp4', 'face-1', near(ANNA, 6), { confidence: 0.97 }), [[20, 25]]);
      await seen(await addFace('/img/v.mp4', 'face-2', near(ANNA, 7), { confidence: 0.96 }), [[2, 4]]);

      await client.execJson<Summary>('assign-faces /img/v.mp4');
      assertEquals((await attrsOf('/img/v.mp4/regions/face-0')).personId, annaId);
      assertEquals((await attrsOf('/img/v.mp4/regions/face-1')).personId, annaId);
      const beside = (await attrsOf('/img/v.mp4/regions/face-2')).personId;
      assertEquals(typeof beside === 'string' && beside !== annaId, true, 'the face beside her is somebody else');
    });

    await t.step('re-running is a no-op', async () => {
      const before = (await unknownPeople()).length;
      const res = await client.execJson<Summary>('assign-faces /img/1.jpg');
      assertEquals(res.faces, 0, 'nothing left to decide');
      assertEquals(res.created, 0);
      assertEquals((await unknownPeople()).length, before);
    });

    await t.step('--no-create attaches but never mints', async () => {
      await makeImage('/img/5.jpg');
      await addFace('/img/5.jpg', 'face-0', dir(3));

      const before = (await unknownPeople()).length;
      const res = await client.execJson<Summary>('assign-faces /img/5.jpg --no-create');
      assertEquals(res.created, 0);
      assertEquals(res.results[0].reason, 'skipped-no-match');
      assertEquals((await attrsOf('/img/5.jpg/regions/face-0')).personId ?? null, null);
      assertEquals((await unknownPeople()).length, before);
    });

    await t.step('--dry-run decides without writing', async () => {
      const before = (await unknownPeople()).length;
      const res = await client.execJson<Summary>('assign-faces /img/5.jpg --dry-run');
      assertEquals(res.created, 1);
      assertEquals((await attrsOf('/img/5.jpg/regions/face-0')).personId ?? null, null);
      assertEquals((await unknownPeople()).length, before);
    });

    await t.step('a locked face is left alone', async () => {
      // A human removed a wrong person from this face; automation must not undo that.
      await makeImage('/img/6.jpg');
      const path = await addFace('/img/6.jpg', 'face-0', near(ANNA, 5));
      await vfs.update(ADMIN_ACCESS, path, { attrs: { assignLocked: true } });

      const res = await client.execJson<Summary>('assign-faces /img/6.jpg');
      assertEquals(res.results[0].reason, 'skipped-locked');
      assertEquals((await attrsOf(path)).personId ?? null, null);
    });

    await t.step('a small low-confidence face may attach but never seeds a person', async () => {
      await makeImage('/img/7.jpg');
      // A background face in a crowd: too small and uncertain to be an identity.
      await addFace('/img/7.jpg', 'face-0', dir(3), { confidence: 0.55, size: 0.045 });

      const before = (await unknownPeople()).length;
      const res = await client.execJson<Summary>('assign-faces /img/7.jpg');
      assertEquals(res.created, 0);
      assertEquals(res.results[0].reason, 'skipped-gate');
      assertEquals((await unknownPeople()).length, before);

      // ...but the same face still joins someone it clearly matches.
      await makeImage('/img/8.jpg');
      await addFace('/img/8.jpg', 'face-0', near(ANNA, 6), { confidence: 0.55, size: 0.045 });
      const res2 = await client.execJson<Summary>('assign-faces /img/8.jpg');
      assertEquals(res2.attached, 1);
      assertEquals((await attrsOf('/img/8.jpg/regions/face-0')).personId, annaId);
    });

    await t.step('a large face the detector is unsure of seeds nobody either', async () => {
      // A blurred bystander or a round ornament passes detection at 0.9 however large it is.
      await makeImage('/img/blur.jpg');
      await addFace('/img/blur.jpg', 'face-0', dir(3), { confidence: 0.9, size: 0.3 });
      const res = await client.execJson<Summary>('assign-faces /img/blur.jpg');
      assertEquals(res.created, 0);
      assertEquals(res.results[0].reason, 'skipped-gate');
    });

    await t.step('a face too small to tell anyone by joins nobody, however alike', async () => {
      // 20 px across: its likeness to Anna is noise, and the most-pictured person would collect it.
      await makeImage('/img/tiny.jpg');
      await addFace('/img/tiny.jpg', 'face-0', near(ANNA, 4), { confidence: 0.95, size: 0.02 });
      const res = await client.execJson<Summary>('assign-faces /img/tiny.jpg');
      assertEquals(res.attached, 0);
      assertEquals(res.results[0].reason, 'skipped-gate');
      assertEquals((await attrsOf('/img/tiny.jpg/regions/face-0')).personId ?? null, null);
    });

    await t.step('a named person is joined only near a face a person gave them', async () => {
      // Erik has a name, and the faces near this one are only ones recognition gave him.
      await client.exec(`person-create ${PEOPLE_ROOT}/erik --name Erik`);
      const erik = await vfs.get(ADMIN_ACCESS, `${PEOPLE_ROOT}/erik`);
      for (const n of [1, 2]) {
        await makeImage(`/img/erik-${n}.jpg`);
        const face = await addFace(`/img/erik-${n}.jpg`, 'face-0', near(DORA.map((v, i) => (i % 2 ? v : -v)), n));
        await vfs.update(ADMIN_ACCESS, face, { attrs: { personId: erik.id, personSource: 'auto', personConfidence: 0.9 } });
      }
      await makeImage('/img/erik-3.jpg');
      const face = await addFace('/img/erik-3.jpg', 'face-0', near(DORA.map((v, i) => (i % 2 ? v : -v)), 3));
      await client.execJson<Summary>('assign-faces --no-create /img/erik-3.jpg');
      assertEquals((await attrsOf(face)).personId ?? null, null);

      // Once a person has said one of them is Erik, the face joins him.
      await vfs.update(ADMIN_ACCESS, '/img/erik-1.jpg/regions/face-0', { attrs: { personSource: 'manual' } });
      await client.execJson<Summary>('assign-faces --no-create /img/erik-3.jpg');
      assertEquals((await attrsOf(face)).personId, erik.id);
    });

    await t.step('faces that belong to nobody take no place in the vote', async () => {
      // Vera's one tagged face lies behind seventy nearer ones without a person, more than a first search reads.
      const VERA = Array.from({ length: DIM }, (_, i) => (i % 8 < 4 ? 1 : -1));
      const off = (seed: number, by: number) => VERA.map((v, i) => (i % 32 === seed % 32 ? v + by : v));
      await client.exec(`person-create ${PEOPLE_ROOT}/vera --name Vera`);
      const vera = await vfs.get(ADMIN_ACCESS, `${PEOPLE_ROOT}/vera`);
      await makeImage('/img/vera-tagged.jpg');
      const tagged = await addFace('/img/vera-tagged.jpg', 'face-0', off(0, 3));
      await vfs.update(ADMIN_ACCESS, tagged, { attrs: { personId: vera.id, personSource: 'manual' } });
      await makeImage('/img/vera-crowd.jpg');
      for (let n = 0; n < 70; n++) await addFace('/img/vera-crowd.jpg', `face-${n}`, off(n, 0.01));

      await makeImage('/img/vera-new.jpg');
      const face = await addFace('/img/vera-new.jpg', 'face-0', VERA);
      const res = await client.execJson<Summary>('assign-faces /img/vera-new.jpg');
      assertEquals([res.attached, res.created], [1, 0]);
      assertEquals((await attrsOf(face)).personId, vera.id);

      // With more faces recognition gave her than vote, the tagged one behind them still vouches.
      for (let n = 0; n < 70; n++) {
        await vfs.update(ADMIN_ACCESS, `/img/vera-crowd.jpg/regions/face-${n}`, { attrs: { personId: vera.id, personSource: 'auto', personConfidence: 0.9 } });
      }
      await makeImage('/img/vera-later.jpg');
      const later = await addFace('/img/vera-later.jpg', 'face-0', VERA);
      await client.execJson<Summary>('assign-faces /img/vera-later.jpg');
      assertEquals((await attrsOf(later)).personId, vera.id);
    });

    await t.step('a face whose first search finds nobody is searched for wider', async () => {
      await makeImage('/img/missed.jpg');
      const missed = await addFace('/img/missed.jpg', 'face-0', near(ANNA, 9));
      const { findSimilar } = vfs;
      let first: number | undefined;
      vfs.findSimilar = async (...args) => {
        const limit = args[3] ?? 0;
        first ??= limit;
        return limit > first ? await findSimilar.apply(vfs, args) : [];
      };
      try {
        await client.execJson<Summary>('assign-faces /img/missed.jpg');
      } finally {
        vfs.findSimilar = findSimilar;
      }
      assertEquals((await attrsOf(missed)).personId, annaId);
    });

    await t.step('face-rematch puts faces back on named people and leaves every other face as it is', async () => {
      const vera = await vfs.get(ADMIN_ACCESS, `${PEOPLE_ROOT}/vera`);
      const VERA = Array.from({ length: DIM }, (_, i) => (i % 8 < 4 ? 1 : -1));
      type Rematch = { faces: number; joined: number; applied: boolean };
      // Hers without a person, hers on an unnamed person it started, and one a person took off her.
      await makeImage('/img/rematch-1.jpg');
      const loose = await addFace('/img/rematch-1.jpg', 'face-0', VERA);
      await makeImage('/img/rematch-2.jpg');
      const alone = await addFace('/img/rematch-2.jpg', 'face-0', VERA);
      await client.exec('mkdir -p /archive/people/unknown');
      await client.exec(`person-create ${PEOPLE_ROOT}/unknown/stray --name Stray`);
      await vfs.update(ADMIN_ACCESS, `${PEOPLE_ROOT}/unknown/stray`, { attrs: { unnamed: true } });
      const stray = await vfs.get(ADMIN_ACCESS, `${PEOPLE_ROOT}/unknown/stray`);
      await vfs.update(ADMIN_ACCESS, alone, { attrs: { personId: stray.id, personSource: 'auto' } });
      await makeImage('/img/rematch-3.jpg');
      const refused = await addFace('/img/rematch-3.jpg', 'face-0', VERA);
      await vfs.update(ADMIN_ACCESS, refused, { attrs: { rejectedPersonIds: [vera.id] } });
      const anna = await attrsOf('/img/1.jpg/regions/face-0');

      const dry = await client.execJson<Rematch>('face-rematch');
      assertEquals([dry.joined, dry.applied], [2, false]);
      assertEquals((await attrsOf(loose)).personId ?? null, null);

      const res = await client.execJson<Rematch>('face-rematch --apply');
      assertEquals([res.joined, res.applied], [2, true]);
      assertEquals([(await attrsOf(loose)).personId, (await attrsOf(alone)).personId], [vera.id, vera.id]);
      assertEquals(await vfs.exists(ADMIN_ACCESS, `${PEOPLE_ROOT}/unknown/stray`), false, 'the unnamed person left with nothing is gone');
      assertEquals((await attrsOf(refused)).personId ?? null, null);
      assertEquals((await attrsOf('/img/1.jpg/regions/face-0')).personId, anna.personId, 'a face nobody named wins keeps its unnamed person');
      assertEquals((await client.execJson<Rematch>('face-rematch --apply')).joined, 0);
    });

    await t.step('a fainter likeness joins a person near in time, or by the setting, which face-rematch follows', async () => {
      const unit = (v: number[]) => v.map((x) => x / Math.sqrt(DIM));
      const IDA = unit(Array.from({ length: DIM }, (_, i) => (i % 8 < 2 || i % 8 > 5 ? 1 : -1)));
      const other = unit(Array.from({ length: DIM }, (_, i) => ((i % 8 < 4) === (i % 2 === 0) ? 1 : -1)));
      const faint = IDA.map((v, i) => 0.48 * v + Math.sqrt(1 - 0.48 ** 2) * other[i]);
      const dated = async (image: string, takenAt: string, vector: number[]) => {
        await makeImage(image);
        await vfs.update(ADMIN_ACCESS, image, { attrs: { takenAt } });
        return await addFace(image, 'face-0', vector);
      };
      await client.exec(`person-create ${PEOPLE_ROOT}/ida --name Ida`);
      const ida = await vfs.get(ADMIN_ACCESS, `${PEOPLE_ROOT}/ida`);
      for (const n of [1, 2]) {
        const face = await dated(`/img/ida-${n}.jpg`, `2015-0${n}-01`, IDA);
        await vfs.update(ADMIN_ACCESS, face, { attrs: { personId: ida.id, personSource: 'human' } });
      }

      const late = await dated('/img/ida-late.jpg', '2022-06-01', faint);
      await client.exec('assign-faces --no-create /img/ida-late.jpg');
      assertEquals((await attrsOf(late)).personId ?? null, null, 'seven years later it is too faint');
      assertEquals((await client.execJson<{ joined: number }>('face-rematch')).joined, 0);
      assertEquals((await client.execJson<{ joined: number }>('CFG_FACE_VOTE_THRESHOLD=0.45 face-rematch')).joined, 1);

      const soon = await dated('/img/ida-soon.jpg', '2016-06-01', faint);
      await client.exec('assign-faces --no-create /img/ida-soon.jpg');
      assertEquals((await attrsOf(soon)).personId, ida.id);

      // Somebody else's face is as near, in a photo too old to vote: too faint to tell them apart.
      await client.exec(`person-create ${PEOPLE_ROOT}/ida-sister --name Iris`);
      const iris = await vfs.get(ADMIN_ACCESS, `${PEOPLE_ROOT}/ida-sister`);
      const third = unit(Array.from({ length: DIM }, (_, i) => ((i % 16 < 8) === (i % 2 === 0) ? 1 : -1)));
      const alike = faint.map((v, i) => 0.48 * v + Math.sqrt(1 - 0.48 ** 2) * third[i]);
      const hers = await dated('/img/iris.jpg', '2005-01-01', alike);
      await vfs.update(ADMIN_ACCESS, hers, { attrs: { personId: iris.id, personSource: 'human' } });
      const either = await dated('/img/ida-either.jpg', '2016-07-01', faint);
      await vfs.update(ADMIN_ACCESS, soon, { attrs: { personId: null, personSource: null } });
      await client.exec('assign-faces --no-create /img/ida-either.jpg');
      assertEquals((await attrsOf(either)).personId ?? null, null);
    });

    await t.step('--reassign leaves a face that no longer wins its person unidentified', async () => {
      // A face an older run put on Anna that looks like nobody: it loses her and starts nobody.
      await makeImage('/img/re-1.jpg');
      const stray = await addFace('/img/re-1.jpg', 'face-0', CARL.map((v) => -v), { confidence: 0.95 });
      await vfs.update(ADMIN_ACCESS, stray, { attrs: { personId: annaId, personSource: 'auto', personConfidence: 0.4 } });
      // A face that started its own person, with nobody else like it: it stays theirs.
      await makeImage('/img/re-2.jpg');
      const seed = await addFace('/img/re-2.jpg', 'face-0', DORA.map((v) => -v), { confidence: 0.95 });
      await client.execJson<Summary>('assign-faces /img/re-2.jpg');
      const seeded = (await attrsOf(seed)).personId;
      const before = (await unknownPeople()).length;

      const res = await client.execJson<Summary & { unassigned: number }>('assign-faces --reassign /img/re-1.jpg');
      assertEquals([res.unassigned, res.created, res.results[0].reason], [1, 0, 'unassigned']);
      const attrs = await attrsOf(stray);
      assertEquals([attrs.personId ?? null, attrs.personSource ?? null], [null, null]);

      const kept = await client.execJson<Summary>('assign-faces --reassign /img/re-2.jpg');
      assertEquals(kept.results[0].reason, 'skipped-assigned');
      assertEquals((await attrsOf(seed)).personId, seeded);
      assertEquals((await unknownPeople()).length, before);

      // Re-decided again, the face it left stays unidentified rather than start somebody.
      const again = await client.execJson<Summary>('assign-faces --reassign /img/re-1.jpg');
      assertEquals([again.created, again.results[0].reason], [0, 'skipped-no-match']);
      assertEquals((await attrsOf(stray)).personId ?? null, null);
      assertEquals((await unknownPeople()).length, before);
    });

    await t.step('the size gate reads the box against the rotated frame', async () => {
      // faceBox is a fraction of the *display* frame, so a rotated image resolves it against
      // the swapped axes: on a 1000x500 raw raster this box would be 90x100 px, but upright
      // (500x1000) it is 45x200 — a shortest side below minCreateSize (48).
      await makeImage('/img/10.jpg', { width: 1000, height: 500, angle: 90 });
      await addFace('/img/10.jpg', 'face-0', dir(7), { confidence: 0.95, size: 0.09, sizeY: 0.2 });

      const res = await client.execJson<Summary>('assign-faces /img/10.jpg');
      assertEquals(res.created, 0);
      assertEquals(res.results[0].reason, 'skipped-gate');
    });

    await t.step('a box-only tag is skipped, having no vector to search with', async () => {
      await makeImage('/img/9.jpg');
      await vfs.create(ADMIN_ACCESS, 'media-region', '/img/9.jpg/regions', 'manual-0', {
        props: { uid: 1000, gid: 1000, mode: 0o644 },
        attrs: { detectedBy: 'manual', confidence: 1, personId: null },
      });

      const res = await client.execJson<Summary>('assign-faces /img/9.jpg');
      assertEquals(res.faces, 0);
      assertEquals(res.created, 0);
    });

    await t.step('an image with no regions directory is not an error', async () => {
      await client.exec('mkdir -p /img');
      await client.exec('echo x > /img/plain.jpg');
      const res = await client.execJson<Summary>('assign-faces /img/plain.jpg');
      assertEquals(res.faces, 0);
    });

    /** The VFS as a redo of the file's faces sees it: `before` runs ahead of the call it names. */
    const racing = (method: 'open' | 'update', path: string, before: () => Promise<unknown>): typeof vfs =>
      new Proxy(vfs, {
        get: (target, prop) => {
          const value = Reflect.get(target, prop, target);
          if (typeof value !== 'function') return value;
          if (prop !== method) return value.bind(target);
          return async (access: unknown, at: string, ...rest: unknown[]) => {
            if (at === path) await before();
            return value.call(target, access, at, ...rest);
          };
        },
      });
    const removeRegion = (path: string) => vfs.unlink(ADMIN_ACCESS, path, path.slice(0, path.lastIndexOf('/')), { recursive: true });

    await t.step('a face a redo removes while the file is read is skipped, the others decided', async () => {
      await makeImage('/img/redo.jpg');
      const kept = await addFace('/img/redo.jpg', 'face-0', ANNA.map((v) => -v), { confidence: 0.95 });
      const gone = await addFace('/img/redo.jpg', 'face-1', BOB.map((v) => -v), { confidence: 0.9 });

      const results = await assignFacesForFile(racing('open', `${gone}/embedding`, () => removeRegion(gone)), ADMIN_ACCESS, '/img/redo.jpg');
      assertEquals(results.map((r) => [r.facePath, r.reason]), [[kept, 'created']]);
    });

    await t.step('a face that goes before its new person is written leaves no person behind', async () => {
      await makeImage('/img/redo-mint.jpg');
      const gone = await addFace('/img/redo-mint.jpg', 'face-0', BOB.map((v) => -v));
      const before = (await unknownPeople()).length;

      const results = await assignFacesForFile(racing('update', gone, () => removeRegion(gone)), ADMIN_ACCESS, '/img/redo-mint.jpg');
      assertEquals(results, []);
      assertEquals((await unknownPeople()).length, before);
    });

    /** Hide a file, or show it again, its other bits kept. */
    const setHidden = async (path: string, hidden: boolean) => {
      const mode = (await vfs.get(ADMIN_ACCESS, path)).props.mode;
      await vfs.update(ADMIN_ACCESS, path, { props: { mode: hidden ? mode | MODE_HIDDEN : mode & ~MODE_HIDDEN } });
    };
    // As the pipeline does it: the administrator seeing hidden things.
    const assign = (path: string) => assignFacesForFile(vfs, ADMIN_ACCESS, path);

    await t.step('a face on a hidden file has no vote, itself hidden or in a hidden folder', async () => {
      const stranger = Array.from({ length: DIM }, (_, i) => (i % 2 ? 1 : -1));
      await makeImage('/img/hid-1.jpg');
      const known = await addFace('/img/hid-1.jpg', 'face-0', near(stranger, 1));
      const [first] = await assign('/img/hid-1.jpg');
      assertEquals(first.reason, 'created');

      await setHidden('/img/hid-1.jpg', true);
      await makeImage('/img/hid-2.jpg');
      const later = await addFace('/img/hid-2.jpg', 'face-0', near(stranger, 2));
      assertEquals((await assignFacesForFile(vfs, ADMIN_ACCESS, '/img/hid-2.jpg', { create: false }))[0].reason, 'skipped-no-match');

      await setHidden('/img/hid-1.jpg', false);
      await setHidden('/img', true);
      await client.exec('mkdir -p /seen');
      await client.exec('echo x > /seen/hid-3.jpg');
      await vfs.update(ADMIN_ACCESS, '/seen/hid-3.jpg', { attrs: { mimetype: 'image/jpeg', width: 1000, height: 1000 } });
      await client.exec('mkdir -p /seen/hid-3.jpg/regions');
      await addFace('/seen/hid-3.jpg', 'face-0', near(stranger, 3));
      assertEquals((await assignFacesForFile(vfs, ADMIN_ACCESS, '/seen/hid-3.jpg', { create: false }))[0].reason, 'skipped-no-match');
      await setHidden('/img', false);

      // Not hidden, it votes again.
      const [joined] = await assign('/img/hid-2.jpg');
      assertEquals([joined.facePath, joined.reason, joined.personId], [later, 'attached', (await attrsOf(known)).personId!]);
    });

    await t.step('a face on a hidden file joins a person, but starts one only once shown', async () => {
      const waits = (path: string) => vfs.get<{ awaitsUnhide?: boolean }>(ADMIN_ACCESS, path).then((n) => n.attrs.awaitsUnhide ?? null);
      await makeImage('/img/hid-4.jpg');
      const joins = await addFace('/img/hid-4.jpg', 'face-0', near(BOB, 9));
      const alone = await addFace('/img/hid-4.jpg', 'face-1', Array.from({ length: DIM }, (_, i) => (i % 4 < 2 ? 1 : -1)));
      await setHidden('/img/hid-4.jpg', true);
      const before = (await unknownPeople()).length;

      const hidden = await assign('/img/hid-4.jpg');
      assertEquals(Object.fromEntries(hidden.map((r) => [r.facePath, r.reason])), { [joins]: 'attached', [alone]: 'skipped-hidden' });
      assertEquals([(await attrsOf(alone)).personId ?? null, await waits(alone)], [null, true]);
      assertEquals((await unknownPeople()).length, before);

      await setHidden('/img/hid-4.jpg', false);
      await setHidden('/img', true);
      assertEquals((await assign('/img/hid-4.jpg')).map((r) => r.reason), ['skipped-hidden'], 'its folder hidden alone');
      await setHidden('/img', false);
      const [shown] = await assign('/img/hid-4.jpg');
      assertEquals([shown.facePath, shown.reason, await waits(alone)], [alone, 'created', null]);
      assertEquals((await unknownPeople()).length, before + 1);
    });

    await t.step('person-detach --rematch places a face again, never back on the person it left', async () => {
      // Two more photos of whoever /img/1 seeded, then a Bob face in a known person of its own.
      await makeImage('/img/rm-1.jpg');
      const annaFace = await addFace('/img/rm-1.jpg', 'face-0', near(ANNA, 5));
      await client.execJson<Summary>('assign-faces /img/rm-1.jpg');
      assertEquals((await attrsOf(annaFace)).personId, annaId);

      // Anna's votes are the only ones near this face, so with Anna ruled out nobody
      // matches: it seeds a new unnamed person rather than going back.
      const res = await client.execJson<{ ok: boolean; rematched: { facePath: string; person: { id: string; unnamed: boolean } | null }[] }>(
        `person-detach --rematch ${annaFace}`,
      );
      assertEquals(res.ok, true);
      const landed = res.rematched[0].person;
      assertEquals(landed !== null && landed.id !== annaId, true);
      assertEquals(landed?.unnamed, true);
      const attrs = await vfs.get<{ personId?: string; rejectedPersonIds?: string[]; personSource?: string }>(ADMIN_ACCESS, annaFace).then((n) => n.attrs);
      assertEquals(attrs.personId, landed?.id);
      assertEquals(attrs.rejectedPersonIds, [annaId]);
      assertEquals(attrs.personSource, 'auto');
    });

    await t.step('a rematched face joins another known person when it looks like them', async () => {
      await makeImage('/img/rm-bob.jpg');
      const bobSeed = await addFace('/img/rm-bob.jpg', 'face-0', near(BOB, 1));
      await client.execJson<Summary>('assign-faces /img/rm-bob.jpg');
      const bobId = (await attrsOf(bobSeed)).personId!;

      // A Bob face wrongly put on Anna by hand.
      await makeImage('/img/rm-wrong.jpg');
      const wrong = await addFace('/img/rm-wrong.jpg', 'face-0', near(BOB, 7));
      await vfs.update(ADMIN_ACCESS, wrong, { attrs: { personId: annaId, personSource: 'manual' } });

      await client.execJson(`person-detach --rematch ${wrong}`);
      assertEquals((await attrsOf(wrong)).personId, bobId);
    });

    await t.step('nobody is recognised on a photo taken before they were born, nor moved there unasked', async () => {
      const dated = async (image: string, takenAt: string, vector: number[]) => {
        await makeImage(image);
        await vfs.update(ADMIN_ACCESS, image, { attrs: { takenAt } });
        return await addFace(image, 'face-0', vector);
      };
      const seed = await dated('/img/bb-2019.jpg', '2019-06-01T12:00:00+02:00', near(DORA, 0));
      await client.execJson<Summary>('assign-faces /img/bb-2019.jpg');
      const doraId = (await attrsOf(seed)).personId!;
      const dora = (await unknownPeople()).find((p) => p.node.id === doraId)!;
      const doraPath = `${PEOPLE_ROOT}/unknown/${dora.name}`;
      await vfs.update(ADMIN_ACCESS, doraPath, { attrs: { born: '2018-04-18T10:34' } });

      // In a photo only dated 2018 it may be her; her look-alike in 2017 is somebody else.
      const sameYear = await dated('/img/bb-2018.jpg', '2018', near(DORA, 2));
      await client.execJson<Summary>('assign-faces /img/bb-2018.jpg');
      assertEquals((await attrsOf(sameYear)).personId, doraId);
      const early = await dated('/img/bb-2017.jpg', '2017-08-01T18:14:39+02:00', near(DORA, 1));
      await client.execJson<Summary>('assign-faces /img/bb-2017.jpg');
      assertEquals((await attrsOf(early)).personId !== doraId, true);

      // Moved there by hand, the 2017 face stays and is reported, until told it is her all the same.
      const kept = await client.execJson<{ ok: boolean; detached: number; beforeBirth: string[]; born: string }>(`person-detach --to ${doraPath} ${early}`);
      assertEquals([kept.ok, kept.detached, kept.beforeBirth, kept.born], [true, 0, [early], '2018-04-18T10:34']);
      assertEquals((await attrsOf(early)).personId !== doraId, true);
      await client.execJson(`person-detach --before-birth --to ${doraPath} ${early}`);
      assertEquals((await attrsOf(early)).personId, doraId);
    });

    await t.step('a profile joins a person, starts none, and nobody joins through it', async () => {
      // Orthogonal to everybody else's direction.
      const turned = (seed: number) => Array.from({ length: DIM }, (_, i) => (i < BLOCK ? (i % 2 === 0 ? 1 : -1) * (i === seed ? 1.02 : 1) : 0));
      const people = (await unknownPeople()).length;
      await makeImage('/img/profile-1.jpg');
      const alone = await addFace('/img/profile-1.jpg', 'face-0', turned(0), { profile: true });
      const first = await client.execJson<Summary>('assign-faces /img/profile-1.jpg');
      assertEquals([first.attached, first.created, first.results[0].reason], [0, 0, 'skipped-gate']);
      assertEquals((await unknownPeople()).length, people);

      // Somebody is on the profile now, and a face just like it still starts a person of its own.
      await vfs.update(ADMIN_ACCESS, alone, { attrs: { personId: 'somebody', personSource: 'manual' } });
      await makeImage('/img/profile-2.jpg');
      const frontal = await addFace('/img/profile-2.jpg', 'face-0', turned(1));
      assertEquals((await client.execJson<Summary>('assign-faces /img/profile-2.jpg')).created, 1);

      await makeImage('/img/profile-3.jpg');
      const joins = await addFace('/img/profile-3.jpg', 'face-0', turned(2), { profile: true });
      assertEquals((await client.execJson<Summary>('assign-faces /img/profile-3.jpg')).attached, 1);
      assertEquals((await attrsOf(joins)).personId, (await attrsOf(frontal)).personId);
    });

    await t.step('a face joins nobody through a face left with somebody who is gone', async () => {
      const GONE = dir(5);
      await makeImage('/img/gone-1.jpg');
      const left = await addFace('/img/gone-1.jpg', 'face-0', near(GONE, 0));
      await client.execJson<Summary>('assign-faces /img/gone-1.jpg');
      const goneId = (await attrsOf(left)).personId!;
      await vfs.unlink(ADMIN_ACCESS, (await vfs.resolveId(ADMIN_ACCESS, goneId))[0].vfsAbsPath, `${PEOPLE_ROOT}/unknown`, { recursive: true });

      await makeImage('/img/gone-2.jpg');
      const next = await addFace('/img/gone-2.jpg', 'face-0', near(GONE, 1));
      const res = await client.execJson<Summary>('assign-faces /img/gone-2.jpg');
      assertEquals([res.attached, res.created], [0, 1]);
      assertNotEquals((await attrsOf(next)).personId, goneId);
    });
  } finally {
    await client.close();
    await testCtx.teardown();
  }
});
