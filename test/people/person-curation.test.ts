/**
 * The curation half of face recognition: listing the people it invented,
 * naming one, merging two, and undoing a run.
 */

import { LOCATIONS_ROOT, PEOPLE_ROOT } from '@archive/paths';
import type { TrashPutResult, TrashRestoreResult } from '@ein/api';
import type { FaceListResult, PersonInfo } from '@archive/people/api';
import { mergePersons, releasePerson } from '@archive/people/person';
import { createResidence } from '@archive/people/residence';
import { matchLinkAccess, MODE_HIDDEN } from '@ein/client';
import { assertEquals } from '@std/assert';
import { toArrayBuffer } from '@std/streams/to-array-buffer';
import { ADMIN_ACCESS } from '@ein/testing';
import { captureTime, createTestContext } from '@ein/testing';

const testCtx = createTestContext({ modules: ['archive'] });

type FaceThumb = { facePath: string; confidence: number };
type UnknownPerson = { id: string; path: string; name: string; faceCount: number; faces: FaceThumb[] };
type UnknownList = { total: number; offset: number; nextOffset?: number; people: UnknownPerson[] };
type NameResult = { ok: boolean; id: string; path: string; slug: string };
type MergeReport = { src: string; dst: string; faces: number; events: number; relations: number; links: number; conflicts: number; deleted: boolean; dryRun: boolean };
type MergeResult = {
  ok: boolean;
  dst: string;
  merged: MergeReport[];
  failed: { src: string; error: string }[];
  faces: number;
  events: number;
  relations: number;
  links: number;
  files: number;
  conflicts: number;
  dryRun: boolean;
};
type ResetResult = { source: string; cleared: number; peopleDeleted: number };
type DetachResult = {
  ok: boolean;
  detached: number;
  locked: number;
  person: { id: string; path: string; name: string } | null;
  removedPeople: string[];
  failed: { facePath: string; error: string }[];
  dryRun: boolean;
};
type DiscardResult = { ok: boolean; discarded: { path: string; regions: number; voices: number }[]; failed: { person: string; error: string }[]; dryRun: boolean };
type PersonFace = { facePath: string; hasFace: boolean; filePath?: string; takenAt?: string; confidence: number; personSource?: string };
type FaceList = {
  person: { id: string; path: string; name: string; unnamed: boolean; faceCount: number };
  total: number;
  offset: number;
  nextOffset?: number;
  faces: PersonFace[];
};

Deno.test({
  name: 'person curation',
  sanitizeResources: false,
  sanitizeOps: false,
}, async (t) => {
  const { vfs } = await testCtx.setup();
  const client = await testCtx.server.createShellClient();

  const attrsOf = (path: string) =>
    vfs.get<{ personId?: string; personSource?: string; unnamed?: boolean; name?: string; assignLocked?: boolean }>(ADMIN_ACCESS, path).then((n) => n.attrs);

  /** An unnamed person with `count` faces, each in its own image. */
  const seedUnknown = async (tag: string, count: number, source = 'cluster') => {
    const person = await vfs.create(ADMIN_ACCESS, 'person', `${PEOPLE_ROOT}/unknown`, tag, {
      props: { uid: 1000, gid: 1000, mode: 0o775 },
      attrs: { name: `Unknown ${tag}`, unnamed: true, origin: 'face', createdBy: 'cluster-faces', createdAt: '2026-07-01T00:00:00Z' },
    });
    await vfs.ensure(ADMIN_ACCESS, 'directory', `${PEOPLE_ROOT}/unknown/${tag}`, 'events', { props: { uid: 1000, gid: 1000, mode: 0o775 } });

    const facePaths: string[] = [];
    for (let i = 0; i < count; i++) {
      const image = `/img/${tag}-${i}.jpg`;
      await client.exec('mkdir -p /img');
      await client.exec(`echo x > ${image}`);
      await vfs.update(ADMIN_ACCESS, image, { attrs: { mimetype: 'image/jpeg' } });
      await client.exec(`mkdir -p ${image}/regions`);
      const fileId = (await vfs.get(ADMIN_ACCESS, image)).id;
      const facePath = `${image}/regions/face-0`;
      await vfs.create(ADMIN_ACCESS, 'media-region', `${image}/regions`, 'face-0', {
        props: { uid: 1000, gid: 1000, mode: 0o644 },
        attrs: {
          fileId,
          personId: person.id,
          personSource: source,
          confidence: 0.9 - i * 0.1,
          detectedBy: 'retinaface-r34+transface',
        },
      });
      await vfs.create(ADMIN_ACCESS, 'embedding', facePath, 'embedding', {
        props: { uid: 1000, gid: 1000, mode: 0o644 },
        attrs: { embeddingType: 'face_transface', capacity: 8 },
      });
      facePaths.push(facePath);
    }
    return { id: person.id, path: `${PEOPLE_ROOT}/unknown/${tag}`, facePaths };
  };

  try {
    await client.exec(`mkdir -p ${PEOPLE_ROOT}/unknown`);

    const big = await seedUnknown('aaa', 3);
    const small = await seedUnknown('bbb', 1);

    await t.step('person-unknown lists them with face counts and crops', async () => {
      const res = await client.execJson<UnknownList>('person-unknown');
      assertEquals(res.total, 2);
      // Sorted by face count, so the person worth naming first is first.
      assertEquals(res.people[0].id, big.id);
      assertEquals(res.people[0].faceCount, 3);
      assertEquals(res.people[1].faceCount, 1);
      // Crops are ordered best-first.
      assertEquals(res.people[0].faces.length, 3);
      assertEquals(res.people[0].faces[0].facePath, big.facePaths[0]);
    });

    await t.step('--faces caps the crops per person', async () => {
      const res = await client.execJson<UnknownList>('person-unknown --faces 1');
      assertEquals(res.people[0].faces.length, 1);
    });

    await t.step('--limit pages, and nextOffset starts the next page until the last', async () => {
      const first = await client.execJson<UnknownList>('person-unknown --limit 1');
      assertEquals(first.people.map((p) => p.id), [big.id]);
      assertEquals(first.total, 2);
      assertEquals(first.nextOffset, 1);

      const second = await client.execJson<UnknownList>(`person-unknown --limit 1 --offset ${first.nextOffset}`);
      assertEquals(second.people.map((p) => p.id), [small.id]);
      assertEquals(second.nextOffset, undefined);
    });

    await t.step('--min-faces drops smaller clusters from the page and the total', async () => {
      const res = await client.execJson<UnknownList>('person-unknown --min-faces 2');
      assertEquals(res.total, 1);
      assertEquals(res.people.map((p) => p.id), [big.id]);
    });

    await t.step('--sort created still counts the faces of the people on its page', async () => {
      // Created at the same instant, so the id breaks the tie.
      const res = await client.execJson<UnknownList>('person-unknown --sort created');
      assertEquals(res.people.map((p) => [p.id, p.faceCount]), [[big.id, 3], [small.id, 1]]);
    });

    await t.step('--limit 0 answers the total alone', async () => {
      const res = await client.execJson<UnknownList>('person-unknown --limit 0');
      assertEquals(res.total, 2);
      assertEquals(res.people, []);
    });

    await t.step('--person returns that exact cluster outside the overview order', async () => {
      const byId = await client.execJson<UnknownList>(`person-unknown --person ${small.id}`);
      assertEquals(byId.total, 1);
      assertEquals(byId.people[0].path, small.path);

      const byPath = await client.execJson<UnknownList>(`person-unknown --person ${small.path}`);
      assertEquals(byPath.people[0].id, small.id);
    });

    await t.step('person-faces returns every face, not the preview handful', async () => {
      const res = await client.execJson<FaceList>(`person-faces ${big.path}`);
      assertEquals(res.total, 3);
      assertEquals(res.person.faceCount, 3);
      assertEquals(res.person.unnamed, true);
      assertEquals(res.faces.length, 3, 'one page holds a small cluster whole');
      assertEquals(res.nextOffset, undefined, 'the last page names no next one');
      // Best first, and each face names the photo it was cut from.
      assertEquals(res.faces.map((f) => Math.round(f.confidence * 10) / 10), [0.9, 0.8, 0.7]);
      assertEquals(res.faces[0].facePath, big.facePaths[0]);
      assertEquals(res.faces[0].filePath, '/img/aaa-0.jpg');
      assertEquals(res.faces.map((face) => face.hasFace), [true, true, true]);
    });

    await t.step('person-faces pages that order, and takes a bare id', async () => {
      const res = await client.execJson<FaceList>(`person-faces aaa -l 1 --offset 1`);
      assertEquals(res.total, 3, 'total is the whole cluster, not the page');
      assertEquals(res.offset, 1);
      assertEquals(res.faces.length, 1);
      assertEquals(res.faces[0].facePath, big.facePaths[1]);
      assertEquals(res.nextOffset, 2, 'a page short of the end says where the next starts');

      const byFile = await client.execJson<FaceList>(`person-faces aaa --sort file`);
      assertEquals(byFile.faces.map((f) => f.filePath), ['/img/aaa-0.jpg', '/img/aaa-1.jpg', '/img/aaa-2.jpg']);
    });

    await t.step('a face on a file in the trash is neither counted nor shown, until the file is restored', async () => {
      const { batch } = await client.execJson<TrashPutResult>('trash put --batch /img/aaa-0.jpg /img/bbb-0.jpg');
      const counts = async () => {
        const [page, one, list] = await Promise.all([
          client.execJson<UnknownList>('person-unknown'),
          client.execJson<UnknownList>(`person-unknown --person ${big.id}`),
          client.execJson<FaceList>(`person-faces ${big.path}`),
        ]);
        const card = (id: string) => page.people.find((p) => p.id === id);
        return { card: card(big.id)?.faceCount, crops: card(big.id)?.faces.length, one: one.people[0].faceCount, list: list.total, small: card(small.id)?.faceCount };
      };
      try {
        // A person with no face left to see is no card at all.
        assertEquals(await counts(), { card: 2, crops: 2, one: 2, list: 2, small: undefined });
        // A person whose every face is in the trash still holds them, so tidying up keeps them.
        assertEquals(await client.execJson<{ kind: string; person: string }[]>('person-check'), []);
      } finally {
        await client.execJson<TrashRestoreResult>(`trash restore ${batch}`);
      }
      assertEquals(await counts(), { card: 3, crops: 3, one: 3, list: 3, small: 1 });
    });

    await t.step('person-faces sorts chronologically, undated faces last', async () => {
      await vfs.update(ADMIN_ACCESS, '/img/aaa-0.jpg', { attrs: captureTime('2003-05-01T10:00:00Z') });
      // A hand-typed time outranks the camera's, and the resolution is what a reader sees —
      // so the fixture stores the resolution, exactly as `file-set-time` would have written it.
      await vfs.update(ADMIN_ACCESS, '/img/aaa-1.jpg', { attrs: captureTime('1999-01-02T03:04:05Z') });

      const byDate = await client.execJson<FaceList>('person-faces aaa --sort date');
      assertEquals(byDate.faces.map((face) => face.filePath), ['/img/aaa-1.jpg', '/img/aaa-0.jpg', '/img/aaa-2.jpg']);
      assertEquals(byDate.faces.map((face) => face.takenAt), ['1999-01-02T03:04:05Z', '2003-05-01T10:00:00Z', undefined]);

      // The order is over every face; a later page is the same order's continuation.
      const second = await client.execJson<FaceList>('person-faces aaa --sort date -l 1 --offset 1');
      assertEquals(second.faces.map((face) => face.filePath), ['/img/aaa-0.jpg']);
      assertEquals(second.faces[0].takenAt, '2003-05-01T10:00:00Z');
      assertEquals(second.nextOffset, 2);
    });

    await t.step('person-faces spreads over the whole list, in its order', async () => {
      const files = async (count: number) => (await client.execJson<FaceListResult>(`person-faces aaa --sort date --spread ${count}`)).faces.map((face) => face.filePath);
      assertEquals(await files(1), ['/img/aaa-0.jpg'], 'the middle one of three');
      assertEquals(await files(2), ['/img/aaa-1.jpg', '/img/aaa-2.jpg']);
      assertEquals(await files(10), ['/img/aaa-1.jpg', '/img/aaa-0.jpg', '/img/aaa-2.jpg'], 'all of them where there are no more');

      const spread = await client.execJson<FaceListResult>('person-faces aaa --sort date --spread 2');
      assertEquals([spread.total, spread.nextOffset], [3, undefined], 'nothing comes after it');
      for (const flags of ['--spread 0', '--spread some', '--spread 2 --limit 1', '--spread 2 --offset 1', '--sort newest --at 2003 --spread 2']) {
        assertEquals([flags, (await client.exec(`person-faces aaa ${flags}`)).success], [flags, false]);
      }
    });

    await t.step('person-faces lists newest first, counts the dates and starts at one', async () => {
      const newest = await client.execJson<FaceListResult>('person-faces aaa --sort newest');
      assertEquals(newest.faces.map((face) => face.filePath), ['/img/aaa-0.jpg', '/img/aaa-1.jpg', '/img/aaa-2.jpg']);
      assertEquals(newest.faces.map((face) => face.date), ['2003-05-01', '1999-01-02', undefined]);
      assertEquals(newest.dates, {
        years: [{ year: 2003, count: 1 }, { year: 1999, count: 1 }],
        months: [{ key: '2003-05', count: 1 }, { key: '1999-01', count: 1 }],
        days: [{ key: '2003-05-01', count: 1 }, { key: '1999-01-02', count: 1 }],
      });

      for (const [at, offset] of [['2003', 0], ['2003-05-01', 0], ['2003-04', 1], ['1999-01', 1], ['1998', 2]] as const) {
        const res = await client.execJson<FaceListResult>(`person-faces aaa --sort newest --at ${at}`);
        assertEquals([at, res.offset, res.faces.length], [at, offset, 3 - offset]);
      }
      // Listed by the date where it was taken: a later instant on an earlier local day comes after.
      await vfs.update(ADMIN_ACCESS, '/img/aaa-2.jpg', { attrs: { takenAt: '2003-04-30T23:00:00-05:00', takenAtUtc: '2003-05-01T04:00:00Z' } });
      await vfs.update(ADMIN_ACCESS, '/img/aaa-1.jpg', { attrs: { takenAt: '2003-05-01T01:00:00+02:00', takenAtUtc: '2003-04-30T23:00:00Z' } });
      const zoned = await client.execJson<FaceListResult>('person-faces aaa --sort newest');
      assertEquals(zoned.faces.map((face) => face.date), ['2003-05-01', '2003-05-01', '2003-04-30']);
      assertEquals((await client.exec('person-faces aaa --sort date --at 2003')).success, false);
      assertEquals((await client.exec('person-faces aaa --sort newest --at may')).success, false);
    });

    await t.step('person-faces refuses a person that is not there', async () => {
      assertEquals((await client.exec(`person-faces ${PEOPLE_ROOT}/unknown/nope`)).success, false);
      assertEquals((await client.exec('person-faces')).success, false);
      assertEquals((await client.exec(`person-faces ${big.path} --sort nonsense`)).success, false);
    });

    let namedPath = '';
    await t.step('person-name moves them into /people, keeping the id', async () => {
      const res = await client.execJson<NameResult>(`person-name ${big.path} --name "Åsa Öberg" --gender female`);
      assertEquals(res.ok, true);
      assertEquals(res.path, `${PEOPLE_ROOT}/Asa_Oberg`);
      assertEquals(res.id, big.id, 'the node id survives the move');
      namedPath = res.path;

      const attrs = await attrsOf(namedPath);
      assertEquals(attrs.name, 'Åsa Öberg');
      assertEquals(Object.hasOwn(attrs, 'unnamed'), false, 'no longer marked auto-created');

      // The faces still resolve to her without being touched.
      for (const f of big.facePaths) assertEquals((await attrsOf(f)).personId, big.id);
      assertEquals((await vfs.resolveId(ADMIN_ACCESS, big.id))[0].vfsAbsPath, namedPath);
    });

    await t.step('a named person drops out of the unidentified list', async () => {
      const res = await client.execJson<UnknownList>('person-unknown');
      assertEquals(res.total, 1);
      assertEquals(res.people[0].id, small.id);
    });

    // A softlink to the source that is not a face: the photographer of an image.
    const photographer = '/img/aaa-0.jpg/photographer';
    await vfs.create(ADMIN_ACCESS, 'softlink', '/img/aaa-0.jpg', 'photographer', {
      props: { uid: 1000, gid: 1000, mode: 0o777, softlink: small.path },
    });
    const linkTarget = async () => (await vfs.get(ADMIN_ACCESS, photographer, { readlink: true })).props.softlink;

    await t.step('person-merge --dry-run reports without changing anything', async () => {
      const res = await client.execJson<MergeResult>(`person-merge ${small.path} ${namedPath} --dry-run`);
      assertEquals(res.faces, 1);
      assertEquals(res.dryRun, true);
      assertEquals(res.merged[0].deleted, false);
      assertEquals(res.links, 1);
      assertEquals(await linkTarget(), small.path);
      assertEquals((await attrsOf(small.facePaths[0])).personId, small.id);
      assertEquals(await vfs.exists(ADMIN_ACCESS, small.path), true);
    });

    await t.step('person-merge re-points the faces and removes the source', async () => {
      const res = await client.execJson<MergeResult>(`person-merge ${small.path} ${namedPath}`);
      assertEquals(res.faces, 1);
      assertEquals(res.merged[0].deleted, true);
      assertEquals(res.links, 1);
      assertEquals(await linkTarget(), namedPath, 'the photographer link follows to the surviving person');

      const attrs = await attrsOf(small.facePaths[0]);
      assertEquals(attrs.personId, big.id, 'the face now belongs to the surviving person');
      // A human decided this, so no later automatic pass may revisit it.
      assertEquals(attrs.personSource, 'manual');
      assertEquals(await vfs.exists(ADMIN_ACCESS, small.path), false);
      assertEquals((await client.execJson<UnknownList>('person-unknown')).total, 0);
    });

    await t.step('merging a person into themselves is refused', async () => {
      const res = await client.exec(`person-merge ${namedPath} ${namedPath}`);
      assertEquals(res.success, false);
    });

    await t.step('face-reset clears only the named provenance', async () => {
      // Two runs to undo separately: one from clustering, one transferred.
      const fromCluster = await seedUnknown('ccc', 2, 'cluster');
      const fromTransfer = await seedUnknown('ddd', 2, 'transfer');

      const res = await client.execJson<ResetResult>('face-reset --source cluster');
      assertEquals(res.cleared, 2);

      for (const f of fromCluster.facePaths) {
        const attrs = await attrsOf(f);
        // Removed, not falsified: the face looks freshly detected again.
        assertEquals(Object.hasOwn(attrs, 'personId'), false);
        assertEquals(Object.hasOwn(attrs, 'personSource'), false);
      }
      for (const f of fromTransfer.facePaths) {
        assertEquals((await attrsOf(f)).personId, fromTransfer.id, 'the transferred run is untouched');
      }
      // The merged face was marked manual, so it survives every reset.
      assertEquals((await attrsOf(small.facePaths[0])).personId, big.id);
    });

    await t.step('face-reset --delete-unnamed removes the people too', async () => {
      const res = await client.execJson<ResetResult>('face-reset --source all --delete-unnamed');
      assertEquals(res.peopleDeleted, 2);
      assertEquals((await client.execJson<UnknownList>('person-unknown')).total, 0);
      // The named person and her manually merged face are still there.
      assertEquals((await attrsOf(namedPath)).name, 'Åsa Öberg');
      assertEquals((await attrsOf(small.facePaths[0])).personId, big.id);
    });

    await t.step('face-reset requires an explicit source', async () => {
      assertEquals((await client.exec('face-reset')).success, false);
      assertEquals((await client.exec('face-reset --source nonsense')).success, false);
    });

    await t.step('person-merge folds several sources into the last argument', async () => {
      // What the overview does with a multi-select: recognition split one person
      // into a big cluster and a tail of small ones.
      const keep = await seedUnknown('m1', 3);
      const tail1 = await seedUnknown('m2', 2);
      const tail2 = await seedUnknown('m3', 1);

      const res = await client.execJson<MergeResult>(`person-merge ${tail1.path} ${tail2.path} ${keep.path}`);
      assertEquals(res.ok, true);
      assertEquals(res.dst, keep.path);
      assertEquals(res.merged.length, 2);
      assertEquals(res.failed.length, 0);
      assertEquals(res.faces, 3, 'the totals are summed across the sources');

      for (const f of [...tail1.facePaths, ...tail2.facePaths]) {
        assertEquals((await attrsOf(f)).personId, keep.id);
      }
      assertEquals(await vfs.exists(ADMIN_ACCESS, tail1.path), false);
      assertEquals(await vfs.exists(ADMIN_ACCESS, tail2.path), false);
      assertEquals((await client.execJson<FaceList>(`person-faces ${keep.path}`)).total, 6);
    });

    await t.step('person-merge moves the files kept with the source', async () => {
      const keep = await seedUnknown('f1', 1);
      const gone = await seedUnknown('f2', 1);
      const alone = await seedUnknown('f3', 1);
      const text = async (path: string) => new TextDecoder().decode(await toArrayBuffer((await vfs.open(ADMIN_ACCESS, path, { mode: 'r' })).readable)).trim();
      await client.exec(`mkdir -p ${keep.path}/files ${gone.path}/files/letters`);
      await client.exec(`echo kept > ${keep.path}/files/cv.txt`);
      await client.exec(`echo moved > ${gone.path}/files/cv.txt`);
      await client.exec(`echo dear > ${gone.path}/files/letters/1962.txt`);
      assertEquals((await client.execJson<PersonInfo>(`person-info ${gone.path}`)).files, 2);
      assertEquals((await client.execJson<PersonInfo>(`person-info ${alone.path}`)).files, undefined);

      const dry = await client.execJson<MergeResult>(`person-merge --dry-run ${gone.path} ${keep.path}`);
      assertEquals([dry.ok, dry.files], [true, 2]);
      assertEquals(await vfs.exists(ADMIN_ACCESS, `${gone.path}/files/cv.txt`), true);

      const res = await client.execJson<MergeResult>(`person-merge ${gone.path} ${keep.path}`);
      assertEquals([res.ok, res.files], [true, 2]);
      assertEquals(await text(`${keep.path}/files/cv.txt`), 'kept');
      assertEquals(await text(`${keep.path}/files/cv-2.txt`), 'moved');
      assertEquals(await text(`${keep.path}/files/letters/1962.txt`), 'dear');

      // To someone with no files of their own yet.
      assertEquals((await client.execJson<MergeResult>(`person-merge ${keep.path} ${alone.path}`)).files, 3);
      assertEquals(await text(`${alone.path}/files/cv.txt`), 'kept');
    });

    await t.step('person-merge moves homes, measurements, comments and the cover', async () => {
      type Full = MergeResult & { merged: (MergeReport & { homes: number; measurements: number; comments: number; cover: boolean; skippedChildren: string[] })[] };
      const keep = await seedUnknown('h1', 1);
      const gone = await seedUnknown('h2', 1);
      const names = async (path: string) => (await vfs.children(ADMIN_ACCESS, path, { follow: false })).map((child) => child.name).sort();
      const link = async (path: string) => {
        const { props, attrs } = await vfs.get<{ relation?: { peerLink: string; from?: string; to?: string }; movedIn?: string }>(ADMIN_ACCESS, path, { follow: false });
        return { target: props.softlink, ...attrs.relation, movedIn: attrs.movedIn };
      };
      for (const place of ['Mill_House', 'Boatyard', 'Lower_Wrenfield']) {
        assertEquals((await client.exec(`mkdir -p ${LOCATIONS_ROOT} && mknode -t location ${LOCATIONS_ROOT}/${place} --as name=${place}`)).success, true);
      }
      const home = async (person: string, place: string, dates = '') =>
        assertEquals((await client.exec(`person-set-home ${dates} ${person} ${LOCATIONS_ROOT}/${place}`)).success, true);
      await home(gone.path, 'Mill_House', '--from 1990 --to 1995');
      await home(gone.path, 'Boatyard');
      await home(keep.path, 'Boatyard', '--from 2001');
      await home(gone.path, 'Lower_Wrenfield', '--from 1970');
      await home(keep.path, 'Lower_Wrenfield', '--from 1980');
      await client.exec(`mkdir ${gone.path}/measurements ${gone.path}/files && echo x > ${gone.path}/files/portrait.jpg`);
      await vfs.update(ADMIN_ACCESS, `${gone.path}/measurements`, { props: { mode: 0o770 } });
      await vfs.create(ADMIN_ACCESS, 'log', `${gone.path}/measurements`, 'weight', { attrs: { unit: 'kg' } });
      await client.exec(`comment add ${gone.path} --body 'The one with the boat'`);
      await client.exec(`comment add ${keep.path} --body 'Seen at the yard'`);
      // A cover among the files kept with the person, which move too.
      await vfs.create(ADMIN_ACCESS, 'softlink', gone.path, 'coverPhoto', { props: { uid: 0, gid: 0, mode: 0o777, softlink: `${gone.path}/files/portrait.jpg` } });

      // A home with other dates at the same place is a person's to settle: nothing is changed.
      const refused = JSON.parse(await client.execString(`JSON_OUTPUT=1 person-merge ${gone.path} ${keep.path} || true`)) as Full;
      assertEquals([refused.ok, refused.failed[0].error.includes('homes/Lower_Wrenfield (1970 –, where'), refused.faces], [false, true, 0]);
      assertEquals(await names(`${gone.path}/homes`), ['Boatyard', 'Lower_Wrenfield', 'Mill_House']);

      const moved = ({ merged: [r] }: Full) => [r.homes, r.measurements, r.comments, r.cover, r.skippedChildren.map((child) => child.split(' ')[0])];
      const expected = [1, 1, 1, true, ['homes/Lower_Wrenfield']];
      assertEquals(moved(await client.execJson<Full>(`person-merge --dry-run --force ${gone.path} ${keep.path}`)), expected);
      assertEquals(await names(`${gone.path}/homes`), ['Boatyard', 'Lower_Wrenfield', 'Mill_House']);
      assertEquals(moved(await client.execJson<Full>(`person-merge --force ${gone.path} ${keep.path}`)), expected);

      const slug = keep.path.split('/').pop()!;
      const resident = `${LOCATIONS_ROOT}/Mill_House/residents/${slug}`;
      assertEquals(await link(`${keep.path}/homes/Mill_House`), { target: `${LOCATIONS_ROOT}/Mill_House`, peerLink: resident, from: '1990', to: '1995', movedIn: '1990' });
      assertEquals((await vfs.get(ADMIN_ACCESS, resident, { follow: false })).props.softlink, keep.path);
      assertEquals((await link(resident)).peerLink, `${keep.path}/homes/Mill_House`);
      assertEquals([(await link(`${keep.path}/homes/Boatyard`)).from, (await link(`${keep.path}/homes/Lower_Wrenfield`)).from], ['2001', '1980'], 'its own stay as they were');
      for (const place of ['Mill_House', 'Boatyard', 'Lower_Wrenfield']) assertEquals(await names(`${LOCATIONS_ROOT}/${place}/residents`), [slug]);
      assertEquals((await vfs.get(ADMIN_ACCESS, `${keep.path}/measurements`)).props.mode & 0o777, 0o770, 'a folder that moves whole stays as closed as it was');
      assertEquals(await names(`${keep.path}/measurements`), ['weight']);
      assertEquals((await client.execJson<{ body: string }[]>(`comment list ${keep.path}`)).map((c) => c.body).sort(), ['Seen at the yard', 'The one with the boat']);
      assertEquals((await vfs.get(ADMIN_ACCESS, `${keep.path}/coverPhoto`, { follow: false })).props.softlink, `${keep.path}/files/portrait.jpg`);

      // A series both have is kept beside the other, and the destination's cover stays, which the report says.
      const third = await seedUnknown('h3', 1);
      await client.exec(`mkdir ${third.path}/measurements`);
      await vfs.create(ADMIN_ACCESS, 'log', `${third.path}/measurements`, 'weight', {});
      await vfs.create(ADMIN_ACCESS, 'softlink', third.path, 'coverPhoto', { props: { uid: 0, gid: 0, mode: 0o777, softlink: '/img/h3-0.jpg' } });
      assertEquals(moved(await client.execJson<Full>(`person-merge ${third.path} ${keep.path}`)), [0, 1, 0, false, ['coverPhoto']]);
      assertEquals(await names(`${keep.path}/measurements`), ['weight', 'weight-2']);
      assertEquals((await vfs.get(ADMIN_ACCESS, `${keep.path}/coverPhoto`, { follow: false })).props.softlink, `${keep.path}/files/portrait.jpg`);
    });

    await t.step('person-merge hands a lip-sync match on to the destination', async () => {
      // A voice that only names the source as the face seen saying its words, not as its person.
      const keep = await seedUnknown('s1', 1);
      const gone = await seedUnknown('s2', 1);
      await client.exec('echo x > /img/s2.mp3 && mkdir -p /img/s2.mp3/voices');
      await vfs.create(ADMIN_ACCESS, 'embedding', '/img/s2.mp3/voices', 'v0', { attrs: { embeddingType: 'voice', asdPersonId: gone.id, asdScore: 0.9 } });

      assertEquals((await client.execJson<MergeResult>(`person-merge ${gone.path} ${keep.path}`)).ok, true);
      assertEquals((await vfs.get<{ asdPersonId?: string }>(ADMIN_ACCESS, '/img/s2.mp3/voices/v0')).attrs.asdPersonId, keep.id);
    });

    await t.step('a failing source does not abandon the rest of the batch', async () => {
      const keep = await seedUnknown('n1', 1);
      const good = await seedUnknown('n2', 1);

      const res = await client.exec(`person-merge ${PEOPLE_ROOT}/unknown/nope ${good.path} ${keep.path}`);
      assertEquals(res.success, false, 'a failure has to be visible in the exit code');
      // ...but the source that could merge, did.
      assertEquals(await vfs.exists(ADMIN_ACCESS, good.path), false);
      assertEquals((await attrsOf(good.facePaths[0])).personId, keep.id);
    });

    await t.step('person-detach --dry-run writes nothing', async () => {
      const person = await seedUnknown('d0', 2);

      const res = await client.execJson<DetachResult>(`person-detach --dry-run --to-new-person ${person.facePaths[0]}`);
      assertEquals(res.detached, 1);
      assertEquals(res.dryRun, true);
      assertEquals(res.person, null, 'a dry run does not mint a person either');
      assertEquals((await attrsOf(person.facePaths[0])).personId, person.id);
    });

    await t.step('person-detach --to-new-person moves only the named faces', async () => {
      // The split half of a wrongly fused cluster: three faces stay, two leave.
      const person = await seedUnknown('d1', 5);
      const leaving = person.facePaths.slice(3);

      const res = await client.execJson<DetachResult>(`person-detach --to-new-person ${leaving.join(' ')}`);
      assertEquals(res.ok, true);
      assertEquals(res.detached, 2);
      assertEquals(res.person?.path.startsWith(`${PEOPLE_ROOT}/unknown/`), true);

      for (const f of leaving) {
        const attrs = await attrsOf(f);
        assertEquals(attrs.personId, res.person!.id);
        // A human decided this, so face-reset and the automatic passes leave it be.
        assertEquals(attrs.personSource, 'manual');
      }
      for (const f of person.facePaths.slice(0, 3)) {
        assertEquals((await attrsOf(f)).personId, person.id, 'the rest of the cluster is untouched');
      }
      assertEquals((await client.execJson<FaceList>(`person-faces ${person.path}`)).total, 3);
      assertEquals((await client.execJson<FaceList>(`person-faces ${res.person!.path}`)).total, 2);
    });

    await t.step('person-detach --to moves faces to an existing person', async () => {
      const from = await seedUnknown('d2', 3);
      const to = await seedUnknown('d3', 1);

      const res = await client.execJson<DetachResult>(`person-detach --to ${to.path} ${from.facePaths[0]}`);
      assertEquals(res.ok, true);
      assertEquals(res.person?.id, to.id);
      assertEquals((await attrsOf(from.facePaths[0])).personId, to.id);
      // A bare id resolves under /people/unknown, the same rule person-merge uses.
      assertEquals((await client.exec(`person-detach --to d3 ${from.facePaths[1]}`)).success, true);
      assertEquals((await attrsOf(from.facePaths[1])).personId, to.id);
    });

    await t.step('a bare person-detach unassigns and locks the face', async () => {
      // The ears, hands and slices of watermelon: not a person at all, so
      // clearing personId alone would just invite assign-faces to re-tag them.
      const person = await seedUnknown('d4', 2);

      const res = await client.execJson<DetachResult>(`person-detach ${person.facePaths[0]}`);
      assertEquals(res.ok, true);
      assertEquals(res.locked, 1);
      assertEquals(res.person, null);

      const attrs = await attrsOf(person.facePaths[0]);
      assertEquals(Object.hasOwn(attrs, 'personId'), false);
      assertEquals(Object.hasOwn(attrs, 'personSource'), false);
      assertEquals(attrs.assignLocked, true);
    });

    await t.step('person-detach removes an unnamed person it leaves empty', async () => {
      const from = await seedUnknown('d8', 1);
      const to = await seedUnknown('d9', 1);

      const res = await client.execJson<DetachResult>(`person-detach --to ${to.path} ${from.facePaths[0]}`);
      assertEquals(res.removedPeople, [from.path]);
      assertEquals(await vfs.exists(ADMIN_ACCESS, from.path), false);
      assertEquals(await vfs.exists(ADMIN_ACCESS, to.path), true);
    });

    await t.step('person-detach gives a person whose representative face left another', async () => {
      const person = await seedUnknown('d10', 2);
      const [leaving, staying] = await Promise.all(person.facePaths.map((path) => vfs.get(ADMIN_ACCESS, path)));
      await vfs.update(ADMIN_ACCESS, person.path, { attrs: { representativeFaceId: leaving.id } });

      const res = await client.execJson<DetachResult>(`person-detach --to-new-person ${person.facePaths[0]}`);
      assertEquals(res.removedPeople, []);
      const attrs = await vfs.get<{ representativeFaceId?: string }>(ADMIN_ACCESS, person.path).then((node) => node.attrs);
      assertEquals(attrs.representativeFaceId, staying.id);
    });

    await t.step('person-detach refuses contradictory targets and reports bad paths', async () => {
      const person = await seedUnknown('d5', 2);

      assertEquals((await client.exec(`person-detach --to ${person.path} --to-new-person ${person.facePaths[0]}`)).success, false);
      assertEquals((await client.exec('person-detach')).success, false);
      // A face node is required — a person is not one.
      assertEquals((await client.exec(`person-detach ${person.path}`)).success, false);

      // One bad path fails the batch without abandoning the good ones.
      const res = await client.exec(`person-detach --to-new-person /img/nope/regions/face-0 ${person.facePaths[0]}`);
      assertEquals(res.success, false);
      assertEquals(Object.hasOwn(await attrsOf(person.facePaths[0]), 'personId'), true);
      assertEquals((await attrsOf(person.facePaths[0])).personSource, 'manual');
    });

    await t.step('person-discard --dry-run writes nothing', async () => {
      const person = await seedUnknown('x1', 2);

      const res = await client.execJson<DiscardResult>(`person-discard --dry-run ${person.path}`);
      assertEquals(res.discarded, [{ path: person.path, regions: 2, voices: 0 }]);
      assertEquals(await vfs.exists(ADMIN_ACCESS, person.path), true);
      assertEquals((await attrsOf(person.facePaths[0])).personId, person.id);
    });

    await t.step('person-discard locks every region and voice and removes the person', async () => {
      const person = await seedUnknown('x2', 3);
      await client.exec('echo x > /img/x2.mp3 && mkdir -p /img/x2.mp3/voices');
      await vfs.create(ADMIN_ACCESS, 'embedding', '/img/x2.mp3/voices', 'v0', { attrs: { embeddingType: 'voice', personId: person.id, personSource: 'voice' } });
      const empty = await seedUnknown('x3', 0);

      // A bare id names a person under /people/unknown, as person-detach --to takes it.
      const res = await client.execJson<DiscardResult>(`person-discard ${person.path} x3`);
      assertEquals(res.ok, true);
      assertEquals(res.discarded, [{ path: person.path, regions: 3, voices: 1 }, { path: empty.path, regions: 0, voices: 0 }]);
      assertEquals(await vfs.exists(ADMIN_ACCESS, person.path), false);
      assertEquals(await vfs.exists(ADMIN_ACCESS, empty.path), false);

      for (const path of [...person.facePaths, '/img/x2.mp3/voices/v0']) {
        const attrs = await attrsOf(path);
        assertEquals(Object.hasOwn(attrs, 'personId'), false, path);
        assertEquals(Object.hasOwn(attrs, 'personSource'), false, path);
        assertEquals(attrs.assignLocked, true, path);
      }
    });

    await t.step('person-discard clears a lip-sync match that names them', async () => {
      const person = await seedUnknown('x6', 1);
      await client.exec('echo x > /img/x6.mp3 && mkdir -p /img/x6.mp3/voices');
      await vfs.create(ADMIN_ACCESS, 'embedding', '/img/x6.mp3/voices', 'v0', { attrs: { embeddingType: 'voice', asdPersonId: person.id, asdScore: 0.9 } });

      assertEquals((await client.execJson<DiscardResult>(`person-discard ${person.path}`)).ok, true);
      assertEquals(Object.hasOwn((await vfs.get(ADMIN_ACCESS, '/img/x6.mp3/voices/v0')).attrs, 'asdPersonId'), false);
    });

    await t.step('person-discard refuses a named person and keeps going', async () => {
      const named = await seedUnknown('x4', 1);
      await vfs.update(ADMIN_ACCESS, named.path, { attrs: { unnamed: null } });
      const junk = await seedUnknown('x5', 1);

      const res = await client.exec(`person-discard ${named.path} ${junk.path}`);
      assertEquals(res.success, false);
      assertEquals(await vfs.exists(ADMIN_ACCESS, named.path), true);
      assertEquals((await attrsOf(named.facePaths[0])).personId, named.id);
      assertEquals(await vfs.exists(ADMIN_ACCESS, junk.path), false);
      assertEquals((await client.exec('person-discard /img/nope')).success, false);
      assertEquals((await client.exec('person-discard')).success, false);
    });

    await t.step('person-fixup --delete-orphans clears unnamed people with no faces', async () => {
      // The routine leftover of a name reaching a face after recognition: assign-faces
      // mints a person for a fresh detection, the detection is then given the name it
      // should have had, and the minted person holds nothing.
      const orphan = await seedUnknown('orphaned', 0);
      const keeper = await seedUnknown('keeper', 2);

      assertEquals((await client.exec('person-fixup --dry-run --delete-orphans')).success, true);
      assertEquals(await vfs.exists(ADMIN_ACCESS, orphan.path), true, 'dry run writes nothing');

      // A tag is a region too, and a person found by voice alone has no region at all.
      const tagged = await seedUnknown('tagged', 0);
      await client.exec('echo x > /img/tagged.jpg && mkdir -p /img/tagged.jpg/regions');
      await vfs.create(ADMIN_ACCESS, 'media-region', '/img/tagged.jpg/regions', 'manual-0', { attrs: { personId: tagged.id, personSource: 'manual' } });
      const heard = await seedUnknown('heard', 0);
      await client.exec('echo x > /img/heard.mp3 && mkdir -p /img/heard.mp3/voices');
      await vfs.create(ADMIN_ACCESS, 'embedding', '/img/heard.mp3/voices', 'v0', { attrs: { embeddingType: 'voice', personId: heard.id } });

      assertEquals((await client.exec('person-fixup --delete-orphans')).success, true);
      assertEquals(await vfs.exists(ADMIN_ACCESS, orphan.path), false);
      assertEquals(await vfs.exists(ADMIN_ACCESS, keeper.path), true, 'a real cluster is not debris');
      assertEquals(await vfs.exists(ADMIN_ACCESS, tagged.path), true, 'a tag holds its person');
      assertEquals(await vfs.exists(ADMIN_ACCESS, heard.path), true, 'so does a voice');
    });

    await t.step('a tag is reported as one, and --rematch refuses it', async () => {
      const person = await seedUnknown('t7', 1);
      await vfs.unlink(ADMIN_ACCESS, `${person.facePaths[0]}/embedding`, person.facePaths[0]);

      const res = await client.execJson<FaceList>(`person-faces ${person.path}`);
      assertEquals(res.faces.map((face) => face.hasFace), [false]);

      // Nothing to match it with: rematching would only take its person away.
      assertEquals((await client.exec(`person-detach --rematch ${person.facePaths[0]}`)).success, false);
      assertEquals((await attrsOf(person.facePaths[0])).personId, person.id);
    });

    await t.step('person-merge leaves the faces from before the destination was born on the source, which stays', async () => {
      const keep = await seedUnknown('bb1', 1);
      const group = await seedUnknown('bb2', 3);
      await vfs.update(ADMIN_ACCESS, keep.path, { attrs: { born: '2018-04' } });
      // Before, on the month of, and after the birth: only the first is surely somebody else.
      for (const [i, takenAt] of ['2018-03-31T23:00:00+02:00', '2018-04', '2019'].entries()) {
        await vfs.update(ADMIN_ACCESS, `/img/bb2-${i}.jpg`, { attrs: { takenAt } });
      }

      const cover = { props: { uid: 0, gid: 0, mode: 0o777, softlink: `${group.facePaths[0]}/image.avif` } };
      await vfs.create(ADMIN_ACCESS, 'softlink', group.path, 'coverPhoto', cover);

      const res = await client.execJson<MergeResult & { beforeBirth: number; merged: (MergeReport & { beforeBirth: string[]; born: string })[] }>(
        `person-merge ${group.path} ${keep.path}`,
      );
      assertEquals([res.ok, res.faces, res.beforeBirth], [true, 2, 1]);
      assertEquals([res.merged[0].beforeBirth, res.merged[0].born, res.merged[0].deleted], [[group.facePaths[0]], '2018-04', false]);
      assertEquals((await attrsOf(group.facePaths[0])).personId, group.id);
      assertEquals((await attrsOf(group.facePaths[1])).personId, keep.id);
      assertEquals(await vfs.exists(ADMIN_ACCESS, group.path), true);
      assertEquals(
        [await vfs.exists(ADMIN_ACCESS, `${group.path}/coverPhoto`, { follow: false }), await vfs.exists(ADMIN_ACCESS, `${keep.path}/coverPhoto`, { follow: false })],
        [true, false],
        'who is kept keeps their cover',
      );

      // person-check exits 1 on whatever it finds, here among the other steps' people too.
      const beforeBirthFound = async () => {
        const out = await client.execString(`person-check --json ${PEOPLE_ROOT}/unknown || true`);
        return (JSON.parse(out) as { kind: string; detail: string }[]).filter((p) => p.kind === 'face-before-birth').map((p) => p.detail);
      };
      assertEquals(await beforeBirthFound(), []);

      // Told it is them all the same, the last face moves and the empty source goes.
      const forced = await client.execJson<MergeResult>(`person-merge --before-birth ${group.path} ${keep.path}`);
      assertEquals([forced.faces, forced.merged[0].deleted], [1, true]);
      assertEquals(await beforeBirthFound(), [`${group.facePaths[0]} was taken before born 2018-04`]);
    });

    // A folder nobody but the administrator may enter.
    await vfs.create(ADMIN_ACCESS, 'directory', '/', 'closed', { props: { uid: 0, gid: 0, mode: 0o700 } });
    await t.step('person-merge re-points the links the caller cannot reach too, without saying where they are', async () => {
      assertEquals((await client.exec('user-create elsa && user-passwd elsa --new-password hunter22')).success, true);
      const elsa = await testCtx.server.createShellClient({ username: 'elsa', password: 'hunter22' });
      const { uid, gid } = (await vfs.get(ADMIN_ACCESS, '/home/elsa')).props;
      const owned = { props: { uid, gid, mode: 0o775 } };
      const makePerson = (slug: string, props = owned.props) => vfs.create(ADMIN_ACCESS, 'person', PEOPLE_ROOT, slug, { props, attrs: { name: slug } });
      const linkTo = (name: string, softlink: string) => vfs.create(ADMIN_ACCESS, 'softlink', '/closed', name, { props: { uid: 0, gid: 0, mode: 0o777, softlink } });
      const linkProps = async (name: string) => (await vfs.get(ADMIN_ACCESS, `/closed/${name}`, { readlink: true })).props;
      const at = (slug: string) => `${PEOPLE_ROOT}/${slug}`;
      const folder = (await vfs.get(ADMIN_ACCESS, PEOPLE_ROOT)).props;
      try {
        await vfs.update(ADMIN_ACCESS, PEOPLE_ROOT, { props: { mode: 0o1777 } });
        await makePerson('Ida_Ek');
        await makePerson('Ida_Eek');
        await linkTo('ida', at('Ida_Eek'));

        const dry = JSON.stringify(await elsa.execJson<MergeResult>(`person-merge --dry-run ${at('Ida_Eek')} ${at('Ida_Ek')}`));
        assertEquals([JSON.parse(dry).links, dry.includes('/closed')], [1, false]);
        assertEquals((await linkProps('ida')).softlink, at('Ida_Eek'));

        const out = JSON.stringify(await elsa.execJson<MergeResult>(`person-merge ${at('Ida_Eek')} ${at('Ida_Ek')}`));
        assertEquals([JSON.parse(out).links, JSON.parse(out).merged[0].deleted, out.includes('/closed')], [1, true, false]);
        assertEquals([(await linkProps('ida')).softlink, (await linkProps('ida')).uid], [at('Ida_Ek'), 0], "it follows, and stays its owner's");

        // Someone who may not remove the source, or all it holds, re-points none of them.
        await makePerson('Ola_Ek', { uid: 0, gid: 0, mode: 0o755 });
        await linkTo('ola', at('Ola_Ek'));
        const refused = await elsa.execString(`JSON_OUTPUT=1 person-merge ${at('Ola_Ek')} ${at('Ida_Ek')} || true`);
        assertEquals((JSON.parse(refused) as MergeResult).failed.length, 1);
        assertEquals((await linkProps('ola')).softlink, at('Ola_Ek'));
        assertEquals(await vfs.exists(ADMIN_ACCESS, at('Ola_Ek')), true);

        await makePerson('Pia_Ek');
        await vfs.create(ADMIN_ACCESS, 'directory', at('Pia_Ek'), 'homes', { props: { uid: 0, gid: 0, mode: 0o755 } });
        await vfs.create(ADMIN_ACCESS, 'directory', `${at('Pia_Ek')}/homes`, 'cabin', { props: { uid: 0, gid: 0, mode: 0o755 } });
        await linkTo('pia', at('Pia_Ek'));
        assertEquals((await elsa.exec(`person-merge ${at('Pia_Ek')} ${at('Ida_Ek')}`)).success, false);
        assertEquals([await vfs.exists(ADMIN_ACCESS, at('Pia_Ek')), (await linkProps('pia')).softlink], [true, at('Pia_Ek')]);

        // Somebody else's comment, and a home at a place she may not write, follow all the same.
        await vfs.create(ADMIN_ACCESS, 'location', LOCATIONS_ROOT, 'Old_Pier', { props: { uid: 0, gid: 0, mode: 0o755 }, attrs: { name: 'Old Pier' } });
        for (const slug of ['Eva_Ek', 'Eva_Eek']) {
          await makePerson(slug);
          await vfs.create(ADMIN_ACCESS, 'directory', at(slug), 'comments', owned);
          await vfs.create(ADMIN_ACCESS, 'file', `${at(slug)}/comments`, `of-${slug}`, { props: { uid: 0, gid: 0, mode: 0o644 } });
        }
        await createResidence(vfs, ADMIN_ACCESS, at('Eva_Eek'), `${LOCATIONS_ROOT}/Old_Pier`, { from: '1950' });
        await vfs.update(ADMIN_ACCESS, `${at('Eva_Eek')}/homes`, owned);
        await vfs.update(ADMIN_ACCESS, `${LOCATIONS_ROOT}/Old_Pier/residents`, { props: { uid: 0, gid: 0, mode: 0o755 } });
        const eva = await mergePersons(vfs, { uid, gid, gids: [gid] }, at('Eva_Eek'), at('Eva_Ek'));
        assertEquals([eva.deleted, eva.homes, eva.comments], [true, 1, 1]);
        assertEquals((await vfs.children(ADMIN_ACCESS, `${at('Eva_Ek')}/comments`)).map((c) => [c.name, c.node.props.uid]).sort(), [['of-Eva_Eek', 0], ['of-Eva_Ek', 0]]);
        const residents = await vfs.children(ADMIN_ACCESS, `${LOCATIONS_ROOT}/Old_Pier/residents`, { follow: false });
        assertEquals(residents.map((c) => [c.name, c.node.props.softlink]), [['Eva_Ek', at('Eva_Ek')]]);

        // One that cannot be changed does not stop the merge, nor the others.
        await makePerson('Siv_Ek');
        await linkTo('siv', at('Siv_Ek'));
        await linkTo('stuck', at('Siv_Ek'));
        const updateEach = vfs.updateEach;
        vfs.updateEach = ((access, changes, ...rest) =>
          updateEach.call(
            vfs,
            access,
            changes.map((change) => change.ref === '/closed/stuck' ? { ...change, ref: '/closed/none' } : change),
            ...rest,
          )) as typeof vfs.updateEach;
        try {
          const report = await mergePersons(vfs, { uid, gid, gids: [gid] }, at('Siv_Ek'), at('Ida_Ek'));
          assertEquals([report.deleted, report.links, report.linksLeft, (await linkProps('siv')).softlink], [true, 1, 1, at('Ida_Ek')]);
        } finally {
          vfs.updateEach = updateEach;
        }

        // A link to a person who becomes a hidden one is hidden with them.
        await makePerson('Una_Ek');
        await vfs.update(ADMIN_ACCESS, at('Ida_Ek'), { props: { mode: MODE_HIDDEN | 0o770 } });
        await linkTo('una', at('Una_Ek'));
        assertEquals((await mergePersons(vfs, { ...ADMIN_ACCESS, seesHidden: true }, at('Una_Ek'), at('Ida_Ek'))).links, 1);
        const una = await linkProps('una');
        assertEquals([una.softlink, una.uid, una.mode & MODE_HIDDEN], [at('Ida_Ek'), uid, MODE_HIDDEN]);
      } finally {
        await vfs.update(ADMIN_ACCESS, PEOPLE_ROOT, { props: { mode: folder.mode } });
        await elsa.close();
      }
    });

    await t.step('what is in a trash follows a merge, and names the destination once restored', async () => {
      const keep = await seedUnknown('bt1', 1);
      const gone = await seedUnknown('bt2', 4);
      await vfs.update(ADMIN_ACCESS, keep.path, { attrs: { born: '2018' } });
      await vfs.update(ADMIN_ACCESS, '/img/bt2-1.jpg', { attrs: { takenAt: '2001' } });
      await vfs.update(ADMIN_ACCESS, gone.facePaths[1], { attrs: { assignLocked: true } });
      await client.exec(`echo x > /img/bt2.mp3 && mkdir -p /img/bt2.mp3/voices /img/bt2 && ln -s ${gone.path} /img/bt2/link`);
      await vfs.create(ADMIN_ACCESS, 'embedding', '/img/bt2.mp3/voices', 'v0', { attrs: { embeddingType: 'voice', personId: gone.id } });
      await vfs.create(ADMIN_ACCESS, 'embedding', '/img/bt2.mp3/voices', 'v1', { attrs: { embeddingType: 'voice', asdPersonId: gone.id } });
      // Out of the caller's reach, and not in a trash.
      await vfs.rename(ADMIN_ACCESS, '/img', 'bt2-2.jpg', '/closed', 'bt2-2.jpg');
      const { batch } = await client.execJson<TrashPutResult>('trash put --batch /img/bt2-0.jpg /img/bt2-1.jpg /img/bt2.mp3 /img/bt2');

      const caller = { uid: 1000, gid: 1000, gids: [1000] };
      const { mode } = (await vfs.get(ADMIN_ACCESS, `${PEOPLE_ROOT}/unknown`)).props;
      await vfs.update(ADMIN_ACCESS, `${PEOPLE_ROOT}/unknown`, { props: { mode: 0o777 } });
      const dry = await mergePersons(vfs, caller, gone.path, keep.path, { dryRun: true });
      assertEquals([dry.faces, dry.voices, dry.facesFreed, dry.links], [3, 1, 1, 1]);
      const report = await mergePersons(vfs, caller, gone.path, keep.path);
      await vfs.update(ADMIN_ACCESS, `${PEOPLE_ROOT}/unknown`, { props: { mode } });
      assertEquals([report.deleted, report.faces, report.voices, report.facesFreed], [true, 3, 1, 1], 'those the caller does not see are counted too');
      assertEquals([report.links, report.linksLeft, report.beforeBirth, report.beforeBirthUnseen], [1, 0, [], 0]);
      assertEquals(JSON.stringify(report).includes('/closed'), false);

      await client.execJson<TrashRestoreResult>(`trash restore ${batch}`);
      assertEquals([(await attrsOf(gone.facePaths[0])).personId, (await attrsOf(gone.facePaths[0])).personSource], [keep.id, 'manual']);
      const early = await attrsOf(gone.facePaths[1]);
      assertEquals([early.personId, early.assignLocked], [undefined, undefined], 'somebody else, whom recognition may find');
      assertEquals((await attrsOf('/closed/bt2-2.jpg/regions/face-0')).personId, keep.id);
      assertEquals((await attrsOf('/img/bt2.mp3/voices/v0')).personId, keep.id);
      assertEquals((await vfs.get<{ asdPersonId?: string }>(ADMIN_ACCESS, '/img/bt2.mp3/voices/v1')).attrs.asdPersonId, keep.id);
      assertEquals((await vfs.get(ADMIN_ACCESS, '/img/bt2/link', { readlink: true })).props.softlink, keep.path);
    });

    await t.step('faces from before the birth that the caller cannot reach keep the source too', async () => {
      const keep = await seedUnknown('bv1', 1);
      const gone = await seedUnknown('bv2', 3);
      await vfs.update(ADMIN_ACCESS, keep.path, { attrs: { born: '2018' } });
      await vfs.update(ADMIN_ACCESS, '/img/bv2-1.jpg', { attrs: { takenAt: '2001' } });
      for (const name of ['bv2-1.jpg', 'bv2-2.jpg']) await vfs.rename(ADMIN_ACCESS, '/img', name, '/closed', name);
      const personOf = async (path: string) => (await attrsOf(`${path}/regions/face-0`)).personId;

      const caller = { uid: 1000, gid: 1000, gids: [1000] };
      const { mode } = (await vfs.get(ADMIN_ACCESS, `${PEOPLE_ROOT}/unknown`)).props;
      // Someone who may not remove the source is not told of them.
      await vfs.update(ADMIN_ACCESS, `${PEOPLE_ROOT}/unknown`, { props: { mode: 0o755 } });
      const refused = await mergePersons(vfs, caller, gone.path, keep.path).then(() => '', (error) => (error as Error).message);
      assertEquals(refused, `${gone.path}: you may not remove it`);

      await vfs.update(ADMIN_ACCESS, `${PEOPLE_ROOT}/unknown`, { props: { mode: 0o777 } });
      try {
        const dry = await mergePersons(vfs, caller, gone.path, keep.path, { dryRun: true });
        assertEquals([dry.faces, dry.beforeBirthUnseen], [1, 1]);
        const report = await mergePersons(vfs, caller, gone.path, keep.path);
        assertEquals([report.deleted, report.faces, report.beforeBirth, report.beforeBirthUnseen], [false, 1, [], 1]);
        assertEquals(JSON.stringify(report).includes('/closed'), false);
        assertEquals([await personOf('/img/bv2-0.jpg'), await personOf('/closed/bv2-1.jpg'), await personOf('/closed/bv2-2.jpg')], [keep.id, gone.id, gone.id]);
        assertEquals(await vfs.exists(ADMIN_ACCESS, gone.path), true, 'an unnamed person with no face the caller sees');

        const forced = await mergePersons(vfs, caller, gone.path, keep.path, { beforeBirth: true });
        assertEquals([forced.deleted, forced.faces, forced.beforeBirthUnseen], [true, 2, 0]);
        assertEquals([await personOf('/closed/bv2-1.jpg'), await personOf('/closed/bv2-2.jpg')], [keep.id, keep.id]);
      } finally {
        await vfs.update(ADMIN_ACCESS, `${PEOPLE_ROOT}/unknown`, { props: { mode } });
      }
    });

    await t.step('an unnamed person whose last face in reach leaves is kept for the ones out of it', async () => {
      const caller = { uid: 1000, gid: 1000, gids: [1000] };
      const person = await seedUnknown('bw1', 2);
      await vfs.rename(ADMIN_ACCESS, '/img', 'bw1-1.jpg', '/closed', 'bw1-1.jpg');
      await vfs.update(ADMIN_ACCESS, person.facePaths[0], { attrs: { personId: null } });
      assertEquals((await releasePerson(vfs, caller, person.id, new Set())).personRemoved, false);
      assertEquals(await vfs.exists(ADMIN_ACCESS, person.path), true);

      await client.exec('mkdir -p /closed/bw1-1.jpg/voices');
      await vfs.create(ADMIN_ACCESS, 'embedding', '/closed/bw1-1.jpg/voices', 'v0', { attrs: { embeddingType: 'voice', asdPersonId: person.id } });
      await client.exec('echo x > /img/bw1.mp3 && mkdir -p /img/bw1.mp3/voices');
      await vfs.create(ADMIN_ACCESS, 'embedding', '/img/bw1.mp3/voices', 'v0', { attrs: { embeddingType: 'voice', asdPersonId: person.id } });
      const { batch } = await client.execJson<TrashPutResult>('trash put --batch /img/bw1.mp3');
      await vfs.update(ADMIN_ACCESS, '/closed/bw1-1.jpg/regions/face-0', { attrs: { personId: null } });
      const { mode } = (await vfs.get(ADMIN_ACCESS, `${PEOPLE_ROOT}/unknown`)).props;
      await vfs.update(ADMIN_ACCESS, `${PEOPLE_ROOT}/unknown`, { props: { mode: 0o777 } });
      assertEquals((await releasePerson(vfs, caller, person.id, new Set())).personRemoved, true);
      await vfs.update(ADMIN_ACCESS, `${PEOPLE_ROOT}/unknown`, { props: { mode } });
      assertEquals((await vfs.get<{ asdPersonId?: string }>(ADMIN_ACCESS, '/closed/bw1-1.jpg/voices/v0')).attrs.asdPersonId, undefined);
      await client.execJson<TrashRestoreResult>(`trash restore ${batch}`);
      assertEquals((await vfs.get<{ asdPersonId?: string }>(ADMIN_ACCESS, '/img/bw1.mp3/voices/v0')).attrs.asdPersonId, undefined);
    });

    await t.step('a link in a trash to a person merged into a hidden one is hidden with them', async () => {
      const keep = await seedUnknown('bu1', 1);
      const gone = await seedUnknown('bu2', 1);
      await vfs.update(ADMIN_ACCESS, keep.path, { props: { mode: MODE_HIDDEN | 0o770 } });
      await client.exec(`mkdir -p /img/bu2 && ln -s ${gone.path} /img/bu2/link`);
      const { entries: [entry] } = await client.execJson<TrashPutResult>('trash put /img/bu2');
      assertEquals((await mergePersons(vfs, { ...ADMIN_ACCESS, seesHidden: true }, gone.path, keep.path)).links, 1);
      await client.execJson<TrashRestoreResult>(`trash restore ${entry.id}`);
      const { softlink, mode } = (await vfs.get({ ...ADMIN_ACCESS, seesHidden: true }, '/img/bu2/link', { readlink: true })).props;
      assertEquals([softlink, mode & MODE_HIDDEN], [keep.path, MODE_HIDDEN]);
    });

    await t.step('person-merge moves what the caller may not read, and refuses before it changes anything', async () => {
      const mia = { uid: 4301, gid: 4301, gids: [4301] };
      const own = { uid: 4301, gid: 4301, mode: 0o775 };
      const other = (mode: number) => ({ uid: 4302, gid: 4302, mode });
      const folder = (await vfs.get(ADMIN_ACCESS, PEOPLE_ROOT)).props;
      const at = (slug: string) => `${PEOPLE_ROOT}/${slug}`;
      const make = (type: string, path: string, props: { uid: number; gid: number; mode: number; tier?: 'db' }) =>
        vfs.create(ADMIN_ACCESS, type, path.slice(0, path.lastIndexOf('/')), path.slice(path.lastIndexOf('/') + 1), { props, attrs: {} });
      const names = async (path: string) =>
        await vfs.exists(ADMIN_ACCESS, path) ? (await vfs.children(ADMIN_ACCESS, path, { follow: false })).map((child) => child.name).sort() : undefined;
      /** Two people of mia's, each with an event. */
      const pair = async (name: string, dstProps = own) => {
        const [from, to] = [at(`${name}_From`), at(`${name}_To`)];
        await make('person', from, own);
        await make('person', to, dstProps);
        await make('directory', `${from}/events`, own);
        await make('file', `${from}/events/born`, own);
        return [from, to];
      };
      const refusal = async (from: string, to: string, opts = {}) => await mergePersons(vfs, mia, from, to, opts).then(() => undefined, (error) => (error as Error).message);
      try {
        await vfs.update(ADMIN_ACCESS, PEOPLE_ROOT, { props: { mode: 0o777 } });

        // Somebody's comment that only they read, a home at a hidden place and a cover in a hidden photo.
        const [from, to] = await pair('Mia');
        await make('directory', `${from}/comments`, own);
        await make('file', `${from}/comments/secret`, { ...other(0o600), tier: 'db' });
        await vfs.create(ADMIN_ACCESS, 'location', LOCATIONS_ROOT, 'Hidden_Cove', { props: other(MODE_HIDDEN | 0o700), attrs: { name: 'Hidden Cove' } });
        await createResidence(vfs, ADMIN_ACCESS, from, `${LOCATIONS_ROOT}/Hidden_Cove`, { from: '1950' });
        await vfs.update(ADMIN_ACCESS, `${from}/homes`, { props: own });
        await make('file', '/img/hidden.jpg', other(MODE_HIDDEN | 0o700));
        await vfs.create(ADMIN_ACCESS, 'softlink', from, 'coverPhoto', { props: { uid: 0, gid: 0, mode: 0o777, softlink: '/img/hidden.jpg' } });
        await matchLinkAccess(vfs, [`${LOCATIONS_ROOT}/Hidden_Cove`, '/img/hidden.jpg']);
        const report = await mergePersons(vfs, mia, from, to);
        assertEquals([report.deleted, report.events, report.comments, report.homes, report.skippedChildren], [true, 1, 0, 0, []]);
        assertEquals([await names(`${to}/comments`), await names(`${to}/homes`), await names(`${LOCATIONS_ROOT}/Hidden_Cove/residents`)], [['secret'], ['Hidden_Cove'], [
          'Mia_To',
        ]]);
        assertEquals((await vfs.get(ADMIN_ACCESS, `${to}/coverPhoto`, { follow: false })).props.softlink, '/img/hidden.jpg');
        const aclOf = async (path: string) => (await vfs.get(ADMIN_ACCESS, path)).props.acl ?? [];
        assertEquals(await aclOf(`${to}/comments/secret`), [], 'as closed to her as it was');

        // A comment the owner of the person could write is the other owner's to write now.
        const [from1, to1] = await pair('Eli');
        await vfs.update(ADMIN_ACCESS, from1, { props: { uid: 4303 } });
        await make('directory', `${from1}/comments`, own);
        await make('file', `${from1}/comments/open`, { ...other(0o664), tier: 'db' });
        await vfs.update(ADMIN_ACCESS, `${from1}/comments/open`, { props: { acl: [{ uid: 4303, mode: 0o6 }] } });
        await mergePersons(vfs, mia, from1, to1);
        assertEquals(await aclOf(`${to1}/comments/open`), [{ uid: 4303, mode: 0o6 }, { uid: 4301, mode: 0o6 }]);

        // What others do to the source while it is merged: a comment closed stays closed, and what is added follows or keeps the source.
        const during = async (from: string, to: string, act: () => Promise<unknown>) => {
          const { findLinks } = vfs;
          let acted = false;
          vfs.findLinks = (async (...args: Parameters<typeof findLinks>) => {
            if (!acted) {
              acted = true;
              await act();
            }
            return await findLinks.apply(vfs, args);
          }) as typeof findLinks;
          try {
            return await mergePersons(vfs, mia, from, to).catch((error) => (error as Error).message);
          } finally {
            vfs.findLinks = findLinks;
          }
        };
        const [from6, to6] = await pair('Hal');
        const added = await during(from6, to6, () => make('file', `${from6}/events/late`, own));
        assertEquals([typeof added === 'object' && [added.deleted, added.events], await names(`${to6}/events`)], [[true, 2], ['born', 'late']]);
        const [from7, to7] = await pair('Isa');
        const odd = await during(from7, to7, () => make('file', `${from7}/odd.txt`, own));
        assertEquals([typeof odd === 'string' && odd.includes('odd.txt came while it was being merged'), await names(from7)], [true, ['events', 'odd.txt']]);

        const [from8, to8] = await pair('Jon');
        await vfs.update(ADMIN_ACCESS, from8, { props: { uid: 4303 } });
        await make('directory', `${from8}/comments`, own);
        await make('file', `${from8}/comments/shut`, { ...other(0o664), tier: 'db' });
        await vfs.update(ADMIN_ACCESS, `${from8}/comments/shut`, { props: { acl: [{ uid: 4303, mode: 0o6 }] } });
        const { renameMany: rename8 } = vfs;
        vfs.renameMany = (async (...args: Parameters<typeof rename8>) => {
          const moved = await rename8.apply(vfs, args);
          const shut = `${to8}/comments/shut`;
          if (await vfs.exists(ADMIN_ACCESS, shut)) await vfs.update(ADMIN_ACCESS, shut, { props: { mode: 0o600, acl: [] } });
          return moved;
        }) as typeof rename8;
        try {
          assertEquals((await mergePersons(vfs, mia, from8, to8)).deleted, true);
        } finally {
          vfs.renameMany = rename8;
        }
        assertEquals([(await vfs.get(ADMIN_ACCESS, `${to8}/comments/shut`)).props.mode & 0o777, await aclOf(`${to8}/comments/shut`)], [0o600, []]);

        // Folders swapped for links to closed ones once they have been checked: what is there is left alone.
        for (const [name, side] of [['Fia', 'from'], ['Gry', 'to']] as const) {
          const [src, dst] = await pair(name);
          const vault = `/vault-${side}`;
          await make('directory', vault, other(0o700));
          await make('file', `${vault}/${side === 'from' ? 'key' : 'own'}`, other(0o600));
          for (const path of [src, dst]) await make('directory', `${path}/files`, own);
          await make('file', `${src}/files/key`, own);
          const swapped = side === 'from' ? src : dst;
          const { renameMany } = vfs;
          let swaps = 0;
          vfs.renameMany = (async (...args: Parameters<typeof renameMany>) => {
            if (swaps++ === 0) {
              await vfs.rename(mia, swapped, 'files', swapped, 'old');
              await vfs.create(mia, 'softlink', swapped, 'files', { props: { uid: 4301, gid: 4301, mode: 0o777, softlink: vault } });
            }
            return await renameMany.apply(vfs, args);
          }) as typeof renameMany;
          try {
            await mergePersons(vfs, mia, src, dst).catch(() => undefined);
          } finally {
            vfs.renameMany = renameMany;
          }
          assertEquals([swaps > 1, await names(vault)], [true, [side === 'from' ? 'key' : 'own']]);
          assertEquals(await names(side === 'from' ? `${dst}/files` : `${dst}/old`), ['key'], 'what was checked is what moved');
        }

        // A folder of the destination's she may not write in.
        const [from2, to2] = await pair('Ada');
        await make('directory', `${from2}/comments`, own);
        await make('file', `${from2}/comments/c`, own);
        await make('directory', `${to2}/comments`, other(0o755));
        assertEquals((await refusal(from2, to2))?.includes('comments (you may not write in that of Ada_To)'), true);
        assertEquals([await names(`${from2}/events`), await names(`${from2}/comments`)], [['born'], ['c']]);
        const forced = await mergePersons(vfs, mia, from2, to2, { force: true });
        assertEquals([forced.deleted, forced.events, forced.skippedChildren.length, await names(`${to2}/comments`)], [true, 1, 1, []]);

        // What she may not take out of the source, or what is hidden from her there, stops it, --force or not.
        for (
          const [name, dir, folderProps, entryProps] of [['Bea', 'measurements', other(0o770), other(0o660)], ['Cia', 'comments', own, other(MODE_HIDDEN | 0o600)]] as const
        ) {
          const [from3, to3] = await pair(name);
          await make('directory', `${from3}/${dir}`, folderProps);
          await make('file', `${from3}/${dir}/x`, entryProps);
          for (const opts of [{}, { force: true }, { dryRun: true }]) assertEquals((await refusal(from3, to3, opts))?.startsWith(`${from3}/${dir}: `), true);
          assertEquals([await names(`${from3}/events`), await names(`${from3}/${dir}`), await names(`${to3}/events`)], [['born'], ['x'], undefined]);
        }

        // Nor what lies deeper, or a source she may not take out of its folder.
        const [from4, to4] = await pair('Dag');
        await make('directory', `${from4}/files`, own);
        await make('directory', `${from4}/files/box`, own);
        await make('file', `${from4}/files/box/h`, other(MODE_HIDDEN | 0o600));
        assertEquals(await refusal(from4, to4), `${from4}/files: holds something hidden`);
        const [from5, to5] = await pair('Ebb');
        await vfs.update(ADMIN_ACCESS, PEOPLE_ROOT, { props: { mode: 0o755 } });
        assertEquals(await refusal(from5, to5), `${from5}: you may not remove it`);
        await vfs.update(ADMIN_ACCESS, PEOPLE_ROOT, { props: { mode: 0o777 } });
        // A child of no folder a merge knows, which she may not read, is not lost unsaid either.
        await make('file', `${from5}/note.txt`, other(0o600));
        assertEquals((await refusal(from5, to5))?.includes('unexpected children (something you may not see)'), true);
        assertEquals([await names(`${from4}/events`), await names(`${from5}/events`)], [['born'], ['born']]);

        // A source that stays keeps what is hidden from her, and the rest moves.
        const keep = await seedUnknown('bh1', 1);
        const group = await seedUnknown('bh2', 1);
        await vfs.update(ADMIN_ACCESS, keep.path, { attrs: { born: '2018' } });
        await vfs.update(ADMIN_ACCESS, '/img/bh2-0.jpg', { attrs: { takenAt: '2001' } });
        await client.exec(`mkdir ${group.path}/files`);
        await make('file', `${group.path}/files/seen.txt`, own);
        await make('file', `${group.path}/files/hidden.txt`, other(MODE_HIDDEN | 0o600));
        const kept = await mergePersons(vfs, { uid: 1000, gid: 1000, gids: [1000] }, group.path, keep.path);
        assertEquals([kept.deleted, kept.files, await names(`${keep.path}/files`), await names(`${group.path}/files`)], [false, 1, ['seen.txt'], ['hidden.txt']]);
      } finally {
        await vfs.update(ADMIN_ACCESS, PEOPLE_ROOT, { props: { mode: folder.mode } });
      }
    });

    await t.step('a source that is kept keeps the links the caller cannot reach', async () => {
      const keep = await seedUnknown('bc1', 1);
      const group = await seedUnknown('bc2', 2);
      await vfs.update(ADMIN_ACCESS, keep.path, { attrs: { born: '2018' } });
      await vfs.update(ADMIN_ACCESS, '/img/bc2-0.jpg', { attrs: { takenAt: '2001' } });
      await vfs.create(ADMIN_ACCESS, 'softlink', '/closed', 'kept', { props: { uid: 0, gid: 0, mode: 0o777, softlink: group.path } });
      const report = await mergePersons(vfs, { uid: 1000, gid: 1000, gids: [1000] }, group.path, keep.path);
      assertEquals([report.deleted, report.links], [false, 0]);
      assertEquals((await vfs.get(ADMIN_ACCESS, '/closed/kept', { readlink: true })).props.softlink, group.path);
    });

    await t.step("a deleted account whose person is merged away is the other person's", async () => {
      const keep = await seedUnknown('bd1', 1);
      const gone = await seedUnknown('bd2', 1);
      await vfs.create(ADMIN_ACCESS, 'file', '/etc', 'former-users.yaml', {});
      await client.exec(`printf '4242:\\n  username: greta\\n  person: ${gone.path}\\n' > /etc/former-users.yaml`);
      assertEquals((await client.exec(`person-merge ${gone.path} ${keep.path}`)).success, true);
      assertEquals((await client.execString('cat /etc/former-users.yaml')).includes(`person: ${keep.path}`), true);
    });
  } finally {
    await client.close();
    await testCtx.teardown();
  }
});
