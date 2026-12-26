/**
 * assign-speakers: each voice of a recording either joins the person a similar voice already
 * belongs to, or — when it spoke long enough — becomes a new unnamed person.
 *
 * The cases that matter are where voices differ from faces: the unit is a whole voice of a
 * recording, founding a person is gated on how long it spoke, and two voices of one recording
 * are never the same person automatically (the diarizer already said they differ).
 */

import { assignSpeakersForFile } from '@archive/media/speaker-assign';
import { PEOPLE_ROOT } from '@archive/paths';
import { MODE_HIDDEN } from '@ein/client';
import { assertEquals } from '@std/assert';
import { ADMIN_ACCESS, createTestContext } from '@ein/testing';

const testCtx = createTestContext({ modules: ['archive'] });

type Result = { speakerPath: string; personId: string | null; created: boolean; reason: string };
type Summary = { file: string; speakers: number; attached: number; created: number; skipped: number; dryRun: boolean; results: Result[] };

const DIM = 64;
const BLOCK = 16;
/** Orthogonal directions (cosine 0) so distinct voices never vote on each other. */
const dir = (group: number) => Array.from({ length: DIM }, (_, i) => (Math.floor(i / BLOCK) === group ? 1 : 0));
const near = (base: number[], seed: number) => base.map((v, i) => (v === 1 && i % BLOCK === seed % BLOCK ? v + 0.02 : v));

const ANNA = dir(0);
const EDVIN = dir(1);

Deno.test({
  name: 'assign-speakers',
  sanitizeResources: false,
  sanitizeOps: false,
}, async (t) => {
  const { vfs } = await testCtx.setup();
  const client = await testCtx.server.createShellClient();

  const attrsOf = (path: string) =>
    vfs.get<{ personId?: string; personSource?: string; assignLocked?: boolean; asdAssisted?: boolean }>(ADMIN_ACCESS, path).then((n) => n.attrs);

  const unknownPeople = async () => {
    try {
      return (await vfs.children(ADMIN_ACCESS, `${PEOPLE_ROOT}/unknown`)).filter((c) => c.node.type === 'person');
    } catch {
      return [];
    }
  };

  const makeRecording = async (file: string) => {
    await client.exec('mkdir -p /rec');
    await client.exec(`echo x > ${file}`);
    await vfs.update(ADMIN_ACCESS, file, { attrs: { mimetype: 'video/mp4' } });
    await client.exec(`mkdir -p ${file}/metadata/transcript/speakers`);
  };

  /** A voice of a recording: its voiceprint, and how long it spoke — what the seed gate reads. */
  const addSpeaker = async (file: string, name: string, vector: number[] | null, opts: { talkSeconds?: number } = {}) => {
    const fileId = (await vfs.get(ADMIN_ACCESS, file)).id;
    const path = `${file}/metadata/transcript/speakers/${name}`;
    await client.exec(
      `mknode -t embedding ${path} --as embeddingType=voice --an capacity=${DIM} --as fileId=${fileId} ` +
        `--as detectedBy=diar_sortformer_4spk-v1 --as speaker=speaker_${name.slice(1)}`,
    );
    const talkSeconds = opts.talkSeconds ?? 30;
    await vfs.update(ADMIN_ACCESS, path, { attrs: { talkSeconds, turns: [[0, talkSeconds]], turnCount: 1 } });
    if (vector) {
      const h = await vfs.open(ADMIN_ACCESS, path, { mode: 'w' });
      try {
        await h.write(new TextEncoder().encode(JSON.stringify(vector)));
      } finally {
        await h.close();
      }
    }
    return path;
  };

  /** A face region of a recording, on screen throughout, with the person fields given. */
  const addRegion = async (file: string, name: string, attrs: Record<string, unknown>) => {
    const path = `${file}/regions/${name}`;
    await client.exec(`mkdir -p ${file}/regions`);
    await client.exec(`mknode -t media-region ${path}`);
    await vfs.update(ADMIN_ACCESS, path, { attrs: { appearances: [[0, 30]], ...attrs } });
    return (await vfs.get(ADMIN_ACCESS, path)).id;
  };

  /** A direction no other voice of these tests is near. */
  const alone = (i: number) => Array.from({ length: DIM }, (_, j) => (j === 3 * BLOCK + 8 + i ? 1 : 0));

  const newPerson = async (name: string) => {
    await client.exec(`mknode -t person ${PEOPLE_ROOT}/${name}`);
    return (await vfs.get(ADMIN_ACCESS, `${PEOPLE_ROOT}/${name}`)).id;
  };

  try {
    await client.exec(`mkdir -p ${PEOPLE_ROOT}`);

    let annaId = '';
    let edvinId = '';

    await t.step('a voice matching nobody becomes a new unnamed person', async () => {
      await makeRecording('/rec/1.mp4');
      const path = await addSpeaker('/rec/1.mp4', 's0', near(ANNA, 0));

      const res = await client.execJson<Summary>('assign-speakers /rec/1.mp4');
      assertEquals(res.created, 1);
      assertEquals(res.attached, 0);

      const people = await unknownPeople();
      assertEquals(people.length, 1);
      annaId = people[0].node.id;
      const personAttrs = people[0].node.attrs as { unnamed?: boolean; origin?: string; representativeFaceId?: string };
      assertEquals(personAttrs.unnamed, true);
      // Found by voice, and with no crop to stand in for them.
      assertEquals(personAttrs.origin, 'voice');
      assertEquals(personAttrs.representativeFaceId, undefined);
      assertEquals((await attrsOf(path)).personId, annaId);
      assertEquals((await attrsOf(path)).personSource, 'auto');
    });

    await t.step('the same voice in a later recording joins, no second person', async () => {
      // The whole point: recognition compounds as recordings arrive.
      await makeRecording('/rec/2.mp4');
      const path = await addSpeaker('/rec/2.mp4', 's0', near(ANNA, 3));

      const res = await client.execJson<Summary>('assign-speakers /rec/2.mp4');
      assertEquals(res.attached, 1);
      assertEquals(res.created, 0);
      assertEquals((await unknownPeople()).length, 1);
      assertEquals((await attrsOf(path)).personId, annaId);
    });

    await t.step('a different voice in the same recording is a different person', async () => {
      await makeRecording('/rec/3.mp4');
      const anna = await addSpeaker('/rec/3.mp4', 's0', near(ANNA, 1));
      const edvin = await addSpeaker('/rec/3.mp4', 's1', near(EDVIN, 0));

      const res = await client.execJson<Summary>('assign-speakers /rec/3.mp4');
      assertEquals(res.attached, 1);
      assertEquals(res.created, 1);
      assertEquals((await attrsOf(anna)).personId, annaId);
      edvinId = (await attrsOf(edvin)).personId ?? '';
      assertEquals(edvinId !== '' && edvinId !== annaId, true);
    });

    await t.step('two voices of one recording never become the same person', async () => {
      // The diarizer said they differ. If it split one person in two, a merge fixes that; two
      // people fused into one would have to be found first.
      await makeRecording('/rec/12.mp4');
      const louder = await addSpeaker('/rec/12.mp4', 's0', near(ANNA, 6), { talkSeconds: 60 });
      const quieter = await addSpeaker('/rec/12.mp4', 's1', near(ANNA, 7), { talkSeconds: 20 });

      const res = await client.execJson<Summary>('assign-speakers /rec/12.mp4');
      // The one who spoke more is decided first and claims the person.
      assertEquals((await attrsOf(louder)).personId, annaId);
      assertEquals((await attrsOf(quieter)).personId, undefined);
      assertEquals(res.results.find((r) => r.speakerPath === quieter)?.reason, 'skipped-taken');
    });

    await t.step('a voice like the last one heard, but unlike the person as a whole, is left undecided', async () => {
      // Three voices 40° apart in their own plane: each is a close neighbour of the one before
      // (cosine 0.77), the third is far from the first (0.17) and from the person's mean (0.5).
      const at = (degrees: number) => {
        const v = Array.from({ length: DIM }, () => 0);
        v[2 * BLOCK] = Math.cos((degrees * Math.PI) / 180);
        v[2 * BLOCK + 1] = Math.sin((degrees * Math.PI) / 180);
        return v;
      };
      await makeRecording('/rec/20.mp4');
      const first = await addSpeaker('/rec/20.mp4', 's0', at(0));
      await client.execJson<Summary>('assign-speakers /rec/20.mp4');
      const personId = (await attrsOf(first)).personId;
      assertEquals(typeof personId, 'string');

      await makeRecording('/rec/21.mp4');
      const second = await addSpeaker('/rec/21.mp4', 's0', at(40));
      await client.execJson<Summary>('assign-speakers /rec/21.mp4');
      assertEquals((await attrsOf(second)).personId, personId);

      await makeRecording('/rec/22.mp4');
      const third = await addSpeaker('/rec/22.mp4', 's0', at(80));
      const before = (await unknownPeople()).length;
      const res = await client.execJson<Summary>('assign-speakers /rec/22.mp4');
      assertEquals(res.results[0].reason, 'skipped-unlike');
      assertEquals((await attrsOf(third)).personId, undefined);
      // Evidence pointed at someone, so it is not somebody new either.
      assertEquals((await unknownPeople()).length, before);
    });

    await t.step('a voice that spoke too little never founds a person', async () => {
      // It may still attach to someone later; what it must not do is invent an identity.
      await makeRecording('/rec/4.mp4');
      await addSpeaker('/rec/4.mp4', 's0', near(dir(2), 0), { talkSeconds: 4 });

      const before = (await unknownPeople()).length;
      const res = await client.execJson<Summary>('assign-speakers /rec/4.mp4');
      assertEquals(res.created, 0);
      assertEquals(res.results[0].reason, 'skipped-gate');
      assertEquals((await unknownPeople()).length, before);
    });

    await t.step('a voice with no vector is skipped rather than guessed at', async () => {
      await makeRecording('/rec/5.mp4');
      await addSpeaker('/rec/5.mp4', 's0', null);

      const res = await client.execJson<Summary>('assign-speakers /rec/5.mp4');
      assertEquals(res.results[0].reason, 'skipped-no-vector');
    });

    await t.step('a locked voice is left alone', async () => {
      await makeRecording('/rec/6.mp4');
      const path = await addSpeaker('/rec/6.mp4', 's0', near(ANNA, 4));
      await vfs.update(ADMIN_ACCESS, path, { attrs: { assignLocked: true } });

      const res = await client.execJson<Summary>('assign-speakers /rec/6.mp4');
      assertEquals(res.results[0].reason, 'skipped-locked');
      assertEquals((await attrsOf(path)).personId, undefined);
    });

    await t.step('a recognised face saying the words attaches the voice on its own', async () => {
      // The cold-start case the video is there for: this person's voice has never been heard, so
      // no voiceprint neighbour can speak for it, and the lip-sync match is the only evidence.
      await client.exec(`mknode -t person ${PEOPLE_ROOT}/cecilia`);
      const ceciliaId = (await vfs.get(ADMIN_ACCESS, `${PEOPLE_ROOT}/cecilia`)).id;
      await makeRecording('/rec/8.mp4');
      const path = await addSpeaker('/rec/8.mp4', 's0', near(dir(3), 0));
      await vfs.update(ADMIN_ACCESS, path, { attrs: { asdPersonId: ceciliaId, asdScore: 0.92 } });

      const res = await client.execJson<Summary>('assign-speakers /rec/8.mp4');
      assertEquals(res.attached, 1);
      assertEquals(res.created, 0);
      const attrs = await attrsOf(path);
      assertEquals(attrs.personId, ceciliaId);
      // Still an ordinary automatic assignment; the vote decided it, not a separate path.
      assertEquals(attrs.personSource, 'auto');
      assertEquals(attrs.asdAssisted, true);
    });

    await t.step('a lip-sync match naming a person who is gone is ignored', async () => {
      // Merged away or deleted: the match must not give the voice someone who does not exist.
      await client.exec(`mknode -t person ${PEOPLE_ROOT}/ghost`);
      const ghostId = (await vfs.get(ADMIN_ACCESS, `${PEOPLE_ROOT}/ghost`)).id;
      await client.exec(`rm -r ${PEOPLE_ROOT}/ghost`);
      await makeRecording('/rec/8b.mp4');
      const path = await addSpeaker('/rec/8b.mp4', 's0', near(dir(2), 7), { talkSeconds: 4 });
      await vfs.update(ADMIN_ACCESS, path, { attrs: { asdPersonId: ghostId, asdScore: 0.95 } });

      const res = await client.execJson<Summary>('assign-speakers /rec/8b.mp4');
      assertEquals(res.attached, 0);
      assertEquals((await attrsOf(path)).personId, undefined);
    });

    await t.step('a weak lip-sync match is ignored', async () => {
      await makeRecording('/rec/9.mp4');
      const path = await addSpeaker('/rec/9.mp4', 's0', near(dir(2), 5), { talkSeconds: 4 });
      await vfs.update(ADMIN_ACCESS, path, { attrs: { asdPersonId: annaId, asdScore: 0.2 } });

      const res = await client.execJson<Summary>('assign-speakers /rec/9.mp4');
      assertEquals(res.attached, 0);
      assertEquals((await attrsOf(path)).personId, undefined);
    });

    await t.step('voices only a machine decided do not outvote a face seen saying the words', async () => {
      // Closer to Edvin's voice, assigned automatically (/rec/3), than to Anna's, yet like Anna's
      // enough to be hers (cosine 0.55). An earlier run's guess, repeated over enough recordings,
      // would outweigh any face; seeing who speaks is the better evidence.
      await makeRecording('/rec/10.mp4');
      const path = await addSpeaker('/rec/10.mp4', 's0', ANNA.map((v, i) => v + 1.5 * EDVIN[i]));
      await vfs.update(ADMIN_ACCESS, path, { attrs: { asdPersonId: annaId, asdScore: 0.95 } });

      await client.execJson<Summary>('assign-speakers /rec/10.mp4');
      const attrs = await attrsOf(path);
      assertEquals(attrs.personId, annaId);
      assertEquals(attrs.asdAssisted, true);
    });

    await t.step('a face in frame while another voice talks is left undecided', async () => {
      // The camera operator speaks while Anna is filmed: the face is confident, but the voice is
      // nothing like any Anna was heard with.
      await makeRecording('/rec/17.mp4');
      const path = await addSpeaker('/rec/17.mp4', 's0', near(EDVIN, 9));
      await vfs.update(ADMIN_ACCESS, path, { attrs: { asdPersonId: annaId, asdScore: 0.95 } });

      const before = (await unknownPeople()).length;
      const res = await client.execJson<Summary>('assign-speakers /rec/17.mp4');
      assertEquals(res.results[0].reason, 'skipped-unlike');
      assertEquals((await attrsOf(path)).personId, undefined);
      assertEquals((await unknownPeople()).length, before);
    });

    await t.step('one face against one voice a person named is left undecided', async () => {
      // Someone on screen mouthing along while a known voice talks: the evidence is split, and
      // the margin rule refuses rather than guessing — and does not mint a third person either.
      await makeRecording('/rec/15.mp4');
      const named = await addSpeaker('/rec/15.mp4', 's0', near(EDVIN, 15));
      await vfs.update(ADMIN_ACCESS, named, { attrs: { personId: edvinId, personSource: 'manual' } });

      await makeRecording('/rec/16.mp4');
      const path = await addSpeaker('/rec/16.mp4', 's0', near(EDVIN, 8));
      await vfs.update(ADMIN_ACCESS, path, { attrs: { asdPersonId: annaId, asdScore: 0.95 } });

      const before = (await unknownPeople()).length;
      const res = await client.execJson<Summary>('assign-speakers /rec/16.mp4');
      assertEquals((await attrsOf(path)).personId, undefined);
      assertEquals(res.created, 0);
      assertEquals(res.results[0].reason, 'skipped-no-match');
      assertEquals((await unknownPeople()).length, before);
    });

    await t.step('enough voices a person named do outvote a mistaken lip-sync match', async () => {
      for (const n of [13, 14]) {
        await makeRecording(`/rec/${n}.mp4`);
        const path = await addSpeaker(`/rec/${n}.mp4`, 's0', near(EDVIN, n));
        await vfs.update(ADMIN_ACCESS, path, { attrs: { personId: edvinId, personSource: 'manual' } });
      }

      await makeRecording('/rec/11.mp4');
      const path = await addSpeaker('/rec/11.mp4', 's0', near(EDVIN, 7));
      await vfs.update(ADMIN_ACCESS, path, { attrs: { asdPersonId: annaId, asdScore: 0.95 } });

      await client.execJson<Summary>('assign-speakers /rec/11.mp4');
      assertEquals((await attrsOf(path)).personId, edvinId, 'the voiceprints won');
    });

    await t.step("a voice tied to the video's own face votes with that face's person", async () => {
      // Across the archive the face looked most like Anna, but in this video it is Dora's: the
      // region decides, so naming the face names the voice.
      const doraId = await newPerson('dora');
      await makeRecording('/rec/30.mp4');
      const region = await addRegion('/rec/30.mp4', 'face-0', { personId: doraId, personSource: 'manual' });
      const path = await addSpeaker('/rec/30.mp4', 's0', alone(0), { talkSeconds: 4 });
      await vfs.update(ADMIN_ACCESS, path, { attrs: { asdRegionId: region, asdPersonId: annaId, asdScore: 0.9 } });

      const res = await client.execJson<Summary>('assign-speakers /rec/30.mp4');
      assertEquals(res.attached, 1);
      const attrs = await attrsOf(path);
      assertEquals(attrs.personId, doraId);
      assertEquals(attrs.asdAssisted, true);
    });

    await t.step('a region that names nobody yet leaves the vote to the archive-wide match', async () => {
      // Not decided yet, or gone since: a re-detect replaces a video's regions.
      for (const n of [31, 32]) {
        const personId = await newPerson(`erik-${n}`);
        await makeRecording(`/rec/${n}.mp4`);
        const regionId = n === 31 ? await addRegion(`/rec/${n}.mp4`, 'face-0', {}) : 'gone';
        const path = await addSpeaker(`/rec/${n}.mp4`, 's0', alone(n - 30), { talkSeconds: 4 });
        await vfs.update(ADMIN_ACCESS, path, { attrs: { asdRegionId: regionId, asdPersonId: personId, asdScore: 0.9 } });
        await client.execJson<Summary>(`assign-speakers /rec/${n}.mp4`);
        assertEquals((await attrsOf(path)).personId, personId, `/rec/${n}.mp4`);
      }
    });

    await t.step('a region a person ruled the match out for leaves the voice without a face', async () => {
      // "Not a person at all", and "not this person": either way the face does not vote.
      const fridaId = await newPerson('frida');
      const cases = [[33, { assignLocked: true, personSource: 'manual' }], [34, { rejectedPersonIds: [fridaId] }]] as const;
      for (const [n, ruling] of cases) {
        await makeRecording(`/rec/${n}.mp4`);
        const region = await addRegion(`/rec/${n}.mp4`, 'face-0', ruling);
        const path = await addSpeaker(`/rec/${n}.mp4`, 's0', alone(n - 30), { talkSeconds: 4 });
        await vfs.update(ADMIN_ACCESS, path, { attrs: { asdRegionId: region, asdPersonId: fridaId, asdScore: 0.9 } });
        const res = await client.execJson<Summary>(`assign-speakers /rec/${n}.mp4`);
        assertEquals(res.results[0].reason, 'skipped-gate', `/rec/${n}.mp4`);
        assertEquals((await attrsOf(path)).personId, undefined);
      }
    });

    await t.step('an automatic voice is decided again once its face is someone', async () => {
      // Voices first: decided while the video's face named nobody, it founded a person of its own.
      // The face assigned since names someone, and the voice goes with it; the person it founded,
      // left holding nothing, goes.
      const gustavId = await newPerson('gustav');
      await makeRecording('/rec/40.mp4');
      const region = await addRegion('/rec/40.mp4', 'face-0', {});
      const path = await addSpeaker('/rec/40.mp4', 's0', alone(5));
      await vfs.update(ADMIN_ACCESS, path, { attrs: { asdRegionId: region, asdPersonId: null, asdScore: 0.9 } });
      const first = await client.execJson<Summary>('assign-speakers /rec/40.mp4');
      assertEquals(first.created, 1);
      const founded = (await attrsOf(path)).personId;
      const before = (await unknownPeople()).length;

      await vfs.update(ADMIN_ACCESS, `/rec/40.mp4/regions/face-0`, { attrs: { personId: gustavId, personSource: 'auto' } });
      const res = await client.execJson<Summary>('assign-speakers /rec/40.mp4');
      assertEquals(res.attached, 1);
      const attrs = await attrsOf(path);
      assertEquals([attrs.personId, attrs.personSource, attrs.asdAssisted], [gustavId, 'auto', true]);
      assertEquals((await unknownPeople()).length, before - 1);
      assertEquals((await unknownPeople()).some((p) => p.node.id === founded), false);
    });

    await t.step('a voice the face decided is decided again when the face is ruled out', async () => {
      // As if the face had said nothing from the start: too little voice to found anyone on, so
      // undecided — not left with the person the face named.
      const hildaId = await newPerson('hilda');
      await makeRecording('/rec/41.mp4');
      const region = await addRegion('/rec/41.mp4', 'face-0', { personId: hildaId, personSource: 'manual' });
      const path = await addSpeaker('/rec/41.mp4', 's0', alone(6), { talkSeconds: 4 });
      await vfs.update(ADMIN_ACCESS, path, { attrs: { asdRegionId: region, asdPersonId: null, asdScore: 0.9 } });
      await client.execJson<Summary>('assign-speakers /rec/41.mp4');
      assertEquals((await attrsOf(path)).personId, hildaId);

      await vfs.update(ADMIN_ACCESS, '/rec/41.mp4/regions/face-0', { attrs: { personId: null, personSource: 'manual', assignLocked: true } });
      const res = await client.execJson<Summary>('assign-speakers /rec/41.mp4');
      assertEquals(res.results[0].reason, 'skipped-gate');
      const attrs = await attrsOf(path);
      assertEquals([attrs.personId, attrs.personSource, attrs.asdAssisted], [undefined, undefined, undefined]);
      // A named person is never deleted for losing a voice.
      assertEquals((await vfs.get(ADMIN_ACCESS, `${PEOPLE_ROOT}/hilda`)).id, hildaId);
    });

    await t.step('a voice the face agrees with, a weak match, or a voice a person named is left alone', async () => {
      const iraId = await newPerson('ira');
      const jonId = await newPerson('jon');
      await makeRecording('/rec/42.mp4');
      const region = await addRegion('/rec/42.mp4', 'face-0', { personId: iraId, personSource: 'manual' });
      const agrees = await addSpeaker('/rec/42.mp4', 's0', alone(7));
      await vfs.update(ADMIN_ACCESS, agrees, { attrs: { asdRegionId: region, asdScore: 0.9, personId: iraId, personSource: 'auto' } });
      const weak = await addSpeaker('/rec/42.mp4', 's1', near(dir(2), 11));
      await vfs.update(ADMIN_ACCESS, weak, { attrs: { asdRegionId: region, asdScore: 0.2, personId: jonId, personSource: 'auto' } });
      const named = await addSpeaker('/rec/42.mp4', 's2', near(dir(2), 12));
      await vfs.update(ADMIN_ACCESS, named, { attrs: { asdRegionId: region, asdScore: 0.9, personId: jonId, personSource: 'manual' } });

      const res = await client.execJson<Summary>('assign-speakers /rec/42.mp4');
      assertEquals(res.speakers, 0);
      assertEquals([(await attrsOf(agrees)).personId, (await attrsOf(weak)).personId, (await attrsOf(named)).personId], [iraId, jonId, jonId]);
    });

    /** Hide a node, or show it again, its other bits kept. */
    const setHidden = async (path: string, hidden: boolean) => {
      const mode = (await vfs.get(ADMIN_ACCESS, path)).props.mode;
      await vfs.update(ADMIN_ACCESS, path, { props: { mode: hidden ? mode | MODE_HIDDEN : mode & ~MODE_HIDDEN } });
    };
    // As the pipeline does it: the administrator seeing hidden things.
    const assign = (path: string, options: Parameters<typeof assignSpeakersForFile>[3] = {}) => assignSpeakersForFile(vfs, ADMIN_ACCESS, path, options);
    const waits = (path: string) => vfs.get<{ awaitsUnhide?: boolean }>(ADMIN_ACCESS, path).then((n) => n.attrs.awaitsUnhide ?? null);

    await t.step('a voice of a hidden recording has no vote, itself hidden or in a hidden folder', async () => {
      const stranger = Array.from({ length: DIM }, (_, i) => (i % 2 ? 1 : -1));
      await makeRecording('/rec/hid-1.mp4');
      const known = await addSpeaker('/rec/hid-1.mp4', 's0', stranger);
      assertEquals((await assign('/rec/hid-1.mp4')).map((r) => r.reason), ['created']);

      await setHidden('/rec/hid-1.mp4', true);
      await makeRecording('/rec/hid-2.mp4');
      const later = await addSpeaker('/rec/hid-2.mp4', 's0', stranger);
      assertEquals((await assign('/rec/hid-2.mp4', { create: false })).map((r) => r.reason), ['skipped-no-match']);
      await setHidden('/rec/hid-1.mp4', false);

      await client.exec('mkdir -p /hid && mv /rec/hid-1.mp4 /hid/');
      await setHidden('/hid', true);
      assertEquals((await assign('/rec/hid-2.mp4', { create: false })).map((r) => r.reason), ['skipped-no-match']);

      // Not hidden, it votes again.
      await setHidden('/hid', false);
      const personId = (await attrsOf(known.replace('/rec/', '/hid/'))).personId!;
      assertEquals((await assign('/rec/hid-2.mp4')).map((r) => [r.speakerPath, r.reason, r.personId]), [[later, 'attached', personId]]);
    });

    await t.step('a person is as their voices in recordings that are not hidden', async () => {
      // One seen voice, and three hidden ones pulling the person's mean away from it.
      const personId = await newPerson('karin');
      const at = (degrees: number) => {
        const v = Array.from({ length: DIM }, () => 0);
        v[2 * BLOCK + 14] = Math.cos((degrees * Math.PI) / 180);
        v[2 * BLOCK + 15] = Math.sin((degrees * Math.PI) / 180);
        return v;
      };
      const held = async (file: string, degrees: number) => {
        await makeRecording(file);
        await vfs.update(ADMIN_ACCESS, await addSpeaker(file, 's0', at(degrees)), { attrs: { personId, personSource: 'manual' } });
      };
      await held('/rec/mean-0.mp4', 0);
      for (const n of [1, 2, 3]) await held(`/rec/mean-${n}.mp4`, 80);
      await makeRecording('/rec/mean-4.mp4');
      await addSpeaker('/rec/mean-4.mp4', 's0', at(-20));

      assertEquals((await assign('/rec/mean-4.mp4', { dryRun: true })).map((r) => r.reason), ['skipped-unlike']);
      for (const n of [1, 2, 3]) await setHidden(`/rec/mean-${n}.mp4`, true);
      assertEquals((await assign('/rec/mean-4.mp4', { dryRun: true })).map((r) => [r.reason, r.personId]), [['attached', personId]]);
    });

    await t.step('a voice of a hidden recording joins a person, but starts one only once shown', async () => {
      await makeRecording('/rec/hid-4.mp4');
      const joins = await addSpeaker('/rec/hid-4.mp4', 's0', near(ANNA, 9), { talkSeconds: 60 });
      const lone = await addSpeaker('/rec/hid-4.mp4', 's1', Array.from({ length: DIM }, (_, i) => (i % 4 < 2 ? 1 : -1)));
      const brief = await addSpeaker('/rec/hid-4.mp4', 's2', Array.from({ length: DIM }, (_, i) => (i % 8 < 4 ? 1 : -1)), { talkSeconds: 4 });
      await setHidden('/rec/hid-4.mp4', true);
      const before = (await unknownPeople()).length;

      assertEquals((await assign('/rec/hid-4.mp4', { dryRun: true })).map((r) => r.reason), ['attached', 'skipped-hidden', 'skipped-gate']);
      assertEquals(await waits(lone), null, 'a dry run marks nothing');
      assertEquals((await assign('/rec/hid-4.mp4')).map((r) => [r.speakerPath, r.reason]), [[joins, 'attached'], [lone, 'skipped-hidden'], [brief, 'skipped-gate']]);
      assertEquals([(await attrsOf(lone)).personId ?? null, await waits(lone), await waits(brief)], [null, true, null]);
      assertEquals((await unknownPeople()).length, before);

      await setHidden('/rec/hid-4.mp4', false);
      await setHidden('/rec', true);
      assertEquals((await assign('/rec/hid-4.mp4')).map((r) => r.reason), ['skipped-hidden', 'skipped-gate'], 'its folder hidden alone');
      await setHidden('/rec', false);
      assertEquals((await assign('/rec/hid-4.mp4')).map((r) => [r.speakerPath, r.reason]), [[lone, 'created'], [brief, 'skipped-gate']]);
      assertEquals(await waits(lone), null);
      assertEquals((await unknownPeople()).length, before + 1);
    });

    await t.step('a voice of a hidden recording that is decided again keeps the person it holds', async () => {
      const path = '/rec/hid-4.mp4/metadata/transcript/speakers/s1';
      const personId = (await attrsOf(path)).personId;
      await setHidden('/rec/hid-4.mp4', true);
      const results = await assign('/rec/hid-4.mp4', { reassign: true });
      assertEquals(results.find((r) => r.speakerPath === path)?.reason, 'skipped-hidden');
      assertEquals([(await attrsOf(path)).personId, await waits(path)], [personId, null]);
      await setHidden('/rec/hid-4.mp4', false);
    });

    await t.step('a dry run decides without writing', async () => {
      await makeRecording('/rec/7.mp4');
      const path = await addSpeaker('/rec/7.mp4', 's0', near(ANNA, 5));

      const before = (await unknownPeople()).length;
      const res = await client.execJson<Summary>('assign-speakers -n /rec/7.mp4');
      assertEquals(res.dryRun, true);
      assertEquals(res.attached, 1);
      assertEquals((await unknownPeople()).length, before);
      assertEquals((await attrsOf(path)).personId, undefined);
    });

    /** The VFS as a redo of the recording's voices sees it: `before` runs ahead of the call it names. */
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
    const removeVoice = (path: string) => vfs.unlink(ADMIN_ACCESS, path, path.slice(0, path.lastIndexOf('/')));

    await t.step('a voice a redo removes while the recording is read is skipped, the others decided', async () => {
      await makeRecording('/rec/redo.mp4');
      const kept = await addSpeaker('/rec/redo.mp4', 's0', ANNA.map((v) => -v), { talkSeconds: 60 });
      const gone = await addSpeaker('/rec/redo.mp4', 's1', EDVIN.map((v) => -v));

      const results = await assignSpeakersForFile(racing('open', gone, () => removeVoice(gone)), ADMIN_ACCESS, '/rec/redo.mp4');
      assertEquals(results.map((r) => [r.speakerPath, r.reason]), [[kept, 'created']]);
    });

    await t.step('a voice that goes before its new person is written leaves no person behind', async () => {
      await makeRecording('/rec/redo-mint.mp4');
      const gone = await addSpeaker('/rec/redo-mint.mp4', 's0', EDVIN.map((v) => -v));
      const before = (await unknownPeople()).length;

      const results = await assignSpeakersForFile(racing('update', gone, () => removeVoice(gone)), ADMIN_ACCESS, '/rec/redo-mint.mp4');
      assertEquals(results, []);
      assertEquals((await unknownPeople()).length, before);
    });

    await t.step('a voice waiting while the person of its face is taken away is not given them', async () => {
      const briefId = await newPerson('brief');
      await makeRecording('/rec/brief.mp4');
      const path = await addSpeaker('/rec/brief.mp4', 's0', alone(5), { talkSeconds: 4 });
      await vfs.update(ADMIN_ACCESS, path, { attrs: { asdPersonId: briefId, asdScore: 0.95 } });
      const { findSimilar } = vfs;
      vfs.findSimilar = async (...args) => {
        await vfs.unlink(ADMIN_ACCESS, `${PEOPLE_ROOT}/brief`, PEOPLE_ROOT, { recursive: true });
        return await findSimilar.apply(vfs, args);
      };
      try {
        assertEquals((await client.execJson<Summary>('assign-speakers /rec/brief.mp4')).attached, 0);
      } finally {
        vfs.findSimilar = findSimilar;
      }
      assertEquals((await attrsOf(path)).personId, undefined);
    });
  } finally {
    await client.close();
    await testCtx.teardown();
  }
});
