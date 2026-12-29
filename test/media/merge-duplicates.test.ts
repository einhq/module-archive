/**
 * merge-duplicates: the kept file is filled in from the drops, never overwritten — fields, links a person made,
 * named boxes, people tags, comments, a paired sidecar, the files under it and the drops' library albums; the drops go to the trash as one
 * batch, leaving their suggested albums with the staged kept file in their place;
 * `trash restore <batch>` undoes it; and what cannot be done is refused before anything changes.
 */

import { ALBUMS_ROOT, CAMERAS_ROOT, LOCATIONS_ROOT, PEOPLE_ROOT } from '@archive/paths';
import { assert, assertEquals } from '@std/assert';
import { join } from '@std/path';
import { ADMIN_ACCESS, createTestContext, testCommands } from '@ein/testing';
import { MODE_HIDDEN } from '@ein/client';
import type { CommentEntry, StarEntry, TrashEntry, TrashRestoreResult } from '@ein/api';
import type { AlbumAddResult, MergeDuplicatesResult } from '@archive/media/api';
import type { RegionAttrs } from '@archive/media/regions';
import { AUTO_ORIGIN, type AutoAlbumMeta, isUserEdited, memberKeyOf } from '@archive/staging/auto-album';
import { suggestionsOf } from '@archive/staging/membership';

const LAKE = `${ALBUMS_ROOT}/lake/files`;
const STAGED = '/home/admin/staging/files/inbox';

type Attrs = {
  description?: string;
  whenManual?: string;
  takenAtNote?: string;
  positionManual?: { lat: number; lng: number };
  labels?: string[];
  cameraPath?: string;
  ocrLanguageManual?: string;
};

Deno.test({ name: 'merge-duplicates', sanitizeResources: false, sanitizeOps: false }, async (t) => {
  const root = await Deno.makeTempDir({ prefix: 'ein-merge-' });
  const testCtx = createTestContext({ modules: ['archive'], fileRoot: root });
  const { vfs } = await testCtx.setup();
  const client = await testCtx.server.createShellClient();
  const cmd = testCommands(client);
  const attrs = (path: string) => client.execJson<Attrs>(`attrs ${path}`);
  const file = (path: string) => cmd.shouldSucceed(`mknode -t file ${path} --as mimetype=image/jpeg`);

  try {
    await client.exec(`mkdir -p ${LAKE} ${STAGED}`);

    let batch = '';
    await t.step('the drops fill in what the kept file lacks, the first drop winning', async () => {
      for (const name of ['keep.jpg', 'copy-1.jpg', 'copy-2.jpg']) await file(`${LAKE}/${name}`);
      await cmd.shouldSucceed(`label add ${LAKE}/keep.jpg boat`);
      await cmd.shouldSucceed(`file-set-description ${LAKE}/copy-1.jpg --text 'A sailboat at dawn'`);
      await cmd.shouldSucceed(`file-set-time ${LAKE}/copy-1.jpg 2019-06 --note 'from the album sleeve'`);
      await cmd.shouldSucceed(`file-set-position ${LAKE}/copy-1.jpg --lat=57.5 --lng=11.9`);
      await cmd.shouldSucceed(`label add ${LAKE}/copy-1.jpg boat lake`);
      await cmd.shouldSucceed(`star ${LAKE}/copy-1.jpg`);
      await cmd.shouldSucceed(`file-set-description ${LAKE}/copy-2.jpg --text 'Another text'`);
      await cmd.shouldSucceed(`label add ${LAKE}/copy-2.jpg dawn`);

      const result = await client.execJson<MergeDuplicatesResult>(
        `merge-duplicates ${LAKE}/keep.jpg ${LAKE}/copy-1.jpg ${LAKE}/copy-2.jpg --label 'Copies of a sailboat'`,
      );
      assertEquals(result.merged, ['description', 'time', 'place', 'labels', 'star']);
      assertEquals(result.trashed, 2);
      assert(result.batch);
      batch = result.batch;

      const kept = await attrs(`${LAKE}/keep.jpg`);
      assertEquals(kept.description, 'A sailboat at dawn');
      assertEquals([kept.whenManual, kept.takenAtNote], ['2019-06', 'from the album sleeve']);
      assertEquals(kept.positionManual, { lat: 57.5, lng: 11.9 });
      assertEquals(kept.labels, ['boat', 'lake', 'dawn']);
      const stars = await client.execJson<StarEntry[]>('star list');
      assertEquals(stars.map((star) => star.target), [`${LAKE}/keep.jpg`]);

      assertEquals(await vfs.exists(ADMIN_ACCESS, `${LAKE}/copy-1.jpg`), false);
      const [row] = await client.execJson<TrashEntry[]>('trash list');
      assertEquals([row.id, row.type, row.count, row.label], [batch, 'batch', 2, 'Copies of a sailboat']);
    });

    await t.step('trash restore of the batch undoes the drop', async () => {
      const back = await client.execJson<TrashRestoreResult>(`trash restore ${batch}`);
      assertEquals(back.restored.map((entry) => entry.path).sort(), [`${LAKE}/copy-1.jpg`, `${LAKE}/copy-2.jpg`]);
      assertEquals(back.remaining, 0);
      assertEquals(await client.execJson<TrashEntry[]>('trash list'), []);
    });

    await t.step('the kept file keeps its own values', async () => {
      await file(`${LAKE}/own.jpg`);
      await cmd.shouldSucceed(`file-set-description ${LAKE}/own.jpg --text 'Mine'`);
      await cmd.shouldSucceed(`file-set-time ${LAKE}/own.jpg 2001`);
      await cmd.shouldSucceed(`file-set-position ${LAKE}/own.jpg --lat=60 --lng=15`);
      await cmd.shouldSucceed(`star ${LAKE}/own.jpg`);

      const result = await client.execJson<MergeDuplicatesResult>(`merge-duplicates ${LAKE}/own.jpg ${LAKE}/copy-2.jpg`);
      assertEquals(result.merged, ['labels']);
      const own = await attrs(`${LAKE}/own.jpg`);
      assertEquals([own.description, own.whenManual, own.positionManual], ['Mine', '2001', { lat: 60, lng: 15 }]);
      assertEquals(own.labels, ['dawn']);
    });

    await t.step('a typed month gives way to the time the kept file has itself in it, and not to one outside it', async () => {
      for (
        const [name, takenAt, merged, kept] of [['in-june.jpg', '2019-06-14T10:12:33+02:00', [], undefined], [
          'in-july.jpg',
          '2019-07-14T10:12:33+02:00',
          ['time'],
          '2019-06',
        ]] as const
      ) {
        for (const each of [name, `small-${name}`]) await file(`${LAKE}/${each}`);
        await vfs.update(ADMIN_ACCESS, `${LAKE}/${name}`, { attrs: { takenAt, takenAtSource: 'camera' } });
        await cmd.shouldSucceed(`file-set-time ${LAKE}/small-${name} 2019-06`);
        const result = await client.execJson<MergeDuplicatesResult>(`merge-duplicates ${LAKE}/${name} ${LAKE}/small-${name}`);
        assertEquals([result.merged, (await attrs(`${LAKE}/${name}`)).whenManual], [merged, kept]);
      }
    });

    await t.step('a dry run says what it would do and changes nothing', async () => {
      await file(`${LAKE}/plain.jpg`);
      const result = await client.execJson<MergeDuplicatesResult>(`merge-duplicates ${LAKE}/plain.jpg ${LAKE}/copy-1.jpg --dry-run`);
      assertEquals([result.dryRun, result.trashed, result.batch], [true, 1, null]);
      assertEquals(result.merged, ['description', 'time', 'place', 'labels']);
      assertEquals(await vfs.exists(ADMIN_ACCESS, `${LAKE}/copy-1.jpg`), true);
      assertEquals((await attrs(`${LAKE}/plain.jpg`)).description, undefined);
    });

    await t.step('refused: the kept file among the drops, a path in the trash, a directory', async () => {
      await cmd.shouldFail(`merge-duplicates ${LAKE}/plain.jpg ${LAKE}/plain.jpg`);
      const [entry] = (await client.execJson<{ entries: TrashEntry[] }>(`trash put ${LAKE}/copy-1.jpg`)).entries;
      await cmd.shouldFail(`merge-duplicates ${LAKE}/plain.jpg ${entry.path}`);
      await cmd.shouldFail(`merge-duplicates ${LAKE}/plain.jpg ${STAGED}`);
      await cmd.shouldFail(`merge-duplicates ${LAKE}/plain.jpg`);
      await client.execJson<TrashRestoreResult>(`trash restore ${entry.id}`);
      assertEquals((await attrs(`${LAKE}/plain.jpg`)).description, undefined);
    });

    await t.step('a kept file the caller cannot write is refused when it would be filled in', async () => {
      await cmd.shouldSucceed('user-create viewer --uid 3100');
      await cmd.shouldSucceed('user-passwd viewer --new-password secret1');
      await file(`${LAKE}/shared.jpg`);
      await vfs.update(ADMIN_ACCESS, `${LAKE}/shared.jpg`, { props: { mode: 0o644 } });
      const viewer = await testCtx.server.createShellClient({ username: 'viewer', password: 'secret1' });
      try {
        await viewer.exec('mkfile /home/viewer/mine.jpg');
        const asViewer = testCommands(viewer);
        await asViewer.shouldSucceed("file-set-description /home/viewer/mine.jpg --text 'A lake'");
        await asViewer.shouldFailWith(`merge-duplicates ${LAKE}/shared.jpg /home/viewer/mine.jpg`, 'cannot write');
        assertEquals(await vfs.exists(ADMIN_ACCESS, '/home/viewer/mine.jpg'), true);
        assertEquals((await attrs(`${LAKE}/shared.jpg`)).description, undefined);
      } finally {
        viewer.close();
      }
    });

    await t.step('named boxes, people tags and comments move onto the kept file, each person once', async () => {
      for (const name of ['faces.jpg', 'faces-copy.jpg']) await file(`${LAKE}/${name}`);
      for (const slug of ['anna', 'bertil', 'cecilia', 'david']) await cmd.shouldSucceed(`person-create ${PEOPLE_ROOT}/${slug} --name ${slug}`);
      const person = async (slug: string) => (await vfs.get(ADMIN_ACCESS, `${PEOPLE_ROOT}/${slug}`)).id;
      const region = (image: string, name: string, attrs: Record<string, unknown>) =>
        vfs.create(ADMIN_ACCESS, 'media-region', `${LAKE}/${image}/regions`, name, { attrs: { fileId: 'x', confidence: 0.9, ...attrs } });
      for (const image of ['faces.jpg', 'faces-copy.jpg']) await vfs.ensure(ADMIN_ACCESS, 'directory', `${LAKE}/${image}`, 'regions');

      // The kept file: a detected face nobody named, and Anna already named.
      await region('faces.jpg', 'face-0', { faceBox: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 }, personId: null });
      await region('faces.jpg', 'face-1', { faceBox: { x: 0.6, y: 0.6, width: 0.2, height: 0.2 }, personId: await person('anna'), personSource: 'manual' });
      // The drop: Bertil on the unnamed face, Cecilia on a box the kept file lacks, Anna again,
      // and a machine's guess that is not carried over.
      const box = (x: number) => ({ x, y: 0.1, width: 0.2, height: 0.2 });
      await region('faces-copy.jpg', 'face-0', { faceBox: { x: 0.11, y: 0.1, width: 0.2, height: 0.2 }, personId: await person('bertil'), personSource: 'manual' });
      await region('faces-copy.jpg', 'manual-0', { faceBox: box(0.4), personId: await person('cecilia'), detectedBy: 'manual', personSource: 'manual' });
      await region('faces-copy.jpg', 'face-1', { faceBox: { x: 0.6, y: 0.6, width: 0.2, height: 0.2 }, personId: await person('anna'), personSource: 'manual' });
      await region('faces-copy.jpg', 'face-2', { faceBox: box(0.7), personId: await person('david'), personSource: 'auto' });
      await vfs.ensure(ADMIN_ACCESS, 'directory', `${LAKE}/faces-copy.jpg`, 'people');
      for (const slug of ['cecilia', 'david']) {
        await vfs.create(ADMIN_ACCESS, 'softlink', `${LAKE}/faces-copy.jpg/people`, slug, { props: { mode: 0o777, softlink: `${PEOPLE_ROOT}/${slug}` } });
      }
      await cmd.shouldSucceed(`comment add ${LAKE}/faces-copy.jpg --body 'Taken from the jetty'`);

      const dry = await client.execJson<MergeDuplicatesResult>(`merge-duplicates ${LAKE}/faces.jpg ${LAKE}/faces-copy.jpg --dry-run`);
      assertEquals(dry.merged, ['faces', 'people', 'comments']);

      const result = await client.execJson<MergeDuplicatesResult>(`merge-duplicates ${LAKE}/faces.jpg ${LAKE}/faces-copy.jpg`);
      assertEquals(result.merged, ['faces', 'people', 'comments']);

      const regions = await vfs.children<RegionAttrs>(ADMIN_ACCESS, `${LAKE}/faces.jpg/regions`);
      const byName = Object.fromEntries(regions.map((entry) => [entry.name, entry.node.attrs]));
      assertEquals(Object.keys(byName).sort(), ['face-0', 'face-1', 'manual-0']);
      assertEquals([byName['face-0'].personId, byName['face-0'].personSource], [await person('bertil'), 'manual']);
      assertEquals(byName['manual-0'].personId, await person('cecilia'));
      assertEquals(byName['manual-0'].faceBox, box(0.4));
      assertEquals(byName['manual-0'].fileId, (await vfs.get(ADMIN_ACCESS, `${LAKE}/faces.jpg`)).id);
      assertEquals(await vfs.exists(ADMIN_ACCESS, `${LAKE}/faces.jpg/regions/manual-0/image.avif`), true);

      // Cecilia is in a box now; David's tag is the one that joins.
      const tags = await vfs.children(ADMIN_ACCESS, `${LAKE}/faces.jpg/people`, { follow: false });
      assertEquals(tags.map((entry) => entry.node.props.softlink), [`${PEOPLE_ROOT}/david`]);

      const comments = await client.execJson<CommentEntry[]>(`comment list ${LAKE}/faces.jpg`);
      assertEquals(comments.map((entry) => [entry.body, entry.author]), [['Taken from the jetty', 'admin']]);
    });

    await t.step('a comment takes the access of the kept file, whoever wrote it and whatever its copy had', async () => {
      const comments = (name: string) => `${LAKE}/${name}/comments`;
      const LINK = 2_000_000_001;
      for (const [name, gid] of [['skippers', 4100], ['rowers', 4200]] as const) await cmd.shouldSucceed(`group-create ${name} --gid ${gid}`);
      for (const [name, uid] of [['owner', 3200], ['writer', 3300]] as const) await cmd.shouldSucceed(`user-create ${name} --uid ${uid}`);
      const open = { uid: 3300, gid: 4100, mode: 0o775, acl: [{ uid: LINK, mode: 0o4 }] };
      const closed = { uid: 3200, gid: 4200, mode: 0o770, acl: [{ gid: 4300, mode: 0o4 }] };
      // The comments folder has the access of its photo, and each comment is `writer`'s.
      const photo = async (name: string, props: typeof open | typeof closed, attrs: Record<string, unknown>[] = [{}]) => {
        await file(`${LAKE}/${name}`);
        await vfs.update(ADMIN_ACCESS, `${LAKE}/${name}`, { props });
        await vfs.ensure(ADMIN_ACCESS, 'directory', `${LAKE}/${name}`, 'comments', { props });
        for (const [i, extra] of attrs.entries()) {
          await vfs.create(ADMIN_ACCESS, 'file', comments(name), `${name}-${i}`, {
            props: { uid: 3300, gid: props.gid, mode: props === open ? 0o664 : 0o660, acl: props.acl, tier: 'db' },
            attrs: { mimetype: 'text/markdown', ...extra },
          });
        }
      };
      const accessOf = async (path: string) => {
        const { uid, gid, mode, acl } = (await vfs.get(ADMIN_ACCESS, path)).props;
        return { uid, gid, mode, acl: acl ?? [] };
      };

      // Onto a closed photo: its group, list and owner, and nothing left of the open one's.
      await photo('closed.jpg', closed, []);
      await photo('open-copy.jpg', open, [{}, { accessPinned: true }]);
      await cmd.shouldSucceed(`merge-duplicates ${LAKE}/closed.jpg ${LAKE}/open-copy.jpg`);
      const shut = await accessOf(`${comments('closed.jpg')}/open-copy.jpg-0`);
      assertEquals([shut.uid, shut.gid, shut.mode], [3300, 4200, 0o660]);
      assertEquals(shut.acl.map((entry) => [entry.uid ?? null, entry.gid ?? null]).sort(), [[3200, null], [null, 4300]].sort());
      // A pinned one keeps its own, closed to everyone else.
      assertEquals(await accessOf(`${comments('closed.jpg')}/open-copy.jpg-1`), { uid: 3300, gid: 4100, mode: 0o660, acl: open.acl });

      // Onto an open one: whoever reads the photo, by a link too, reads the comment. A hidden one stays hidden.
      await photo('open.jpg', open, []);
      await photo('closed-copy.jpg', closed, [{}, {}]);
      const hidden = `${comments('closed-copy.jpg')}/closed-copy.jpg-1`;
      await vfs.update(ADMIN_ACCESS, hidden, { props: { mode: 0o660 | MODE_HIDDEN } });
      await vfs.update(ADMIN_ACCESS, `${LAKE}/open.jpg`, { props: { acl: open.acl } });
      const seeing = await testCtx.server.createShellClient();
      try {
        await testCommands(seeing).shouldSucceed(`hidden on --password=admin && merge-duplicates ${LAKE}/open.jpg ${LAKE}/closed-copy.jpg`);
      } finally {
        seeing.close();
      }
      const shown = { uid: 3300, gid: 4100, mode: 0o664, acl: open.acl };
      assertEquals(await accessOf(`${comments('open.jpg')}/closed-copy.jpg-0`), shown);
      assertEquals(await accessOf(`${comments('open.jpg')}/closed-copy.jpg-1`), { ...shown, mode: 0o664 | MODE_HIDDEN });

      // On a file that keeps what is said of it from visitors, no link opens a comment.
      await photo('paper.jpg', open, []);
      await vfs.update(ADMIN_ACCESS, `${LAKE}/paper.jpg`, { attrs: { visitorAttrs: ['mimetype'] } });
      await photo('paper-copy.jpg', open, [{}, { accessPinned: true }]);
      await cmd.shouldSucceed(`merge-duplicates ${LAKE}/paper.jpg ${LAKE}/paper-copy.jpg`);
      for (const at of [0, 1]) assertEquals((await accessOf(`${comments('paper.jpg')}/paper-copy.jpg-${at}`)).acl.filter(({ uid }) => uid === LINK), []);

      // A pinned one everyone else read is read by everyone with an account where they read the file, and by nobody else.
      const USERS = 1002;
      const paper = async (name: string, props: typeof open | typeof closed) => {
        await file(`${LAKE}/${name}`);
        await vfs.update(ADMIN_ACCESS, `${LAKE}/${name}`, { props, attrs: { visitorAttrs: ['mimetype'] } });
      };
      await paper('read-paper.jpg', open);
      await photo('read-paper-copy.jpg', open, [{ accessPinned: true }]);
      await cmd.shouldSucceed(`merge-duplicates ${LAKE}/read-paper.jpg ${LAKE}/read-paper-copy.jpg`);
      const pinned = { uid: 3300, gid: 4100, mode: 0o660, acl: [{ gid: USERS, mode: 0o4 }] };
      assertEquals(await accessOf(`${comments('read-paper.jpg')}/read-paper-copy.jpg-0`), pinned);

      await paper('shut-paper.jpg', closed);
      await photo('shut-paper-copy.jpg', open, [{ accessPinned: true }]);
      await cmd.shouldSucceed(`merge-duplicates ${LAKE}/shut-paper.jpg ${LAKE}/shut-paper-copy.jpg`);
      assertEquals(await accessOf(`${comments('shut-paper.jpg')}/shut-paper-copy.jpg-0`), { ...pinned, acl: [] });

      // One closed to everyone else stays closed to them.
      await paper('own-paper.jpg', open);
      await photo('own-paper-copy.jpg', closed, [{ accessPinned: true }]);
      await cmd.shouldSucceed(`merge-duplicates ${LAKE}/own-paper.jpg ${LAKE}/own-paper-copy.jpg`);
      assertEquals(await accessOf(`${comments('own-paper.jpg')}/own-paper-copy.jpg-0`), { uid: 3300, gid: 4200, mode: 0o660, acl: closed.acl });

      // Nor does a comments folder left open let a visitor read one.
      await paper('left-open.jpg', open);
      await vfs.ensure(ADMIN_ACCESS, 'directory', `${LAKE}/left-open.jpg`, 'comments');
      await vfs.update(ADMIN_ACCESS, comments('left-open.jpg'), { props: open });
      await photo('left-open-copy.jpg', open, [{}, { accessPinned: true }]);
      await cmd.shouldSucceed(`merge-duplicates ${LAKE}/left-open.jpg ${LAKE}/left-open-copy.jpg`);
      for (const at of [0, 1]) assertEquals(await accessOf(`${comments('left-open.jpg')}/left-open-copy.jpg-${at}`), pinned);

      // A photo shared with the group instead of with everyone else gives it the same.
      const shared = { ...closed, acl: [{ gid: USERS, mode: 0o4 }] };
      await photo('lent.jpg', shared, []);
      await photo('lent-copy.jpg', open, [{ accessPinned: true }]);
      await cmd.shouldSucceed(`merge-duplicates ${LAKE}/lent.jpg ${LAKE}/lent-copy.jpg`);
      assertEquals((await accessOf(`${comments('lent.jpg')}/lent-copy.jpg-0`)).acl.filter(({ gid }) => gid === USERS), [{ gid: USERS, mode: 0o4 }]);

      // A file someone keeps among the comments is none, and keeps its access.
      await photo('open-too.jpg', open, []);
      await photo('with-file.jpg', closed, [{ mimetype: 'application/pdf' }]);
      const own = await accessOf(`${comments('with-file.jpg')}/with-file.jpg-0`);
      await cmd.shouldSucceed(`merge-duplicates ${LAKE}/open-too.jpg ${LAKE}/with-file.jpg`);
      assertEquals(await accessOf(`${comments('open-too.jpg')}/with-file.jpg-0`), own);
    });

    await t.step('a box whose crop has no bytes, marked lost or not, gets an empty one that is marked lost', async () => {
      const [keep, drop] = [`${LAKE}/crops.mp4`, `${LAKE}/crops-copy.mp4`];
      const names = ['kept', 'gone', 'cut-short', 'marked', 'never-made'];
      for (const path of [keep, drop]) await cmd.shouldSucceed(`mknode -t file ${path} --as mimetype=video/mp4`);
      await vfs.ensure(ADMIN_ACCESS, 'directory', drop, 'regions');
      for (const [i, name] of names.entries()) {
        const region = `${drop}/regions/manual-${i}`;
        await cmd.shouldSucceed(`person-create ${PEOPLE_ROOT}/${name} --name ${name}`);
        await vfs.create(ADMIN_ACCESS, 'media-region', `${drop}/regions`, `manual-${i}`, {
          attrs: {
            fileId: 'x',
            faceBox: { x: i * 0.2, y: 0.1, width: 0.1, height: 0.1 },
            atSeconds: i,
            appearances: [[i, i + 1]],
            personId: (await vfs.get(ADMIN_ACCESS, `${PEOPLE_ROOT}/${name}`)).id,
            personSource: 'manual',
          },
        });
        if (name === 'never-made') continue;
        await cmd.shouldSucceed(`echo -n crop > ${region}/image.avif`);
        const { id } = await vfs.get(ADMIN_ACCESS, drop);
        await vfs.update(ADMIN_ACCESS, `${region}/image.avif`, { attrs: { mimetype: 'image/avif', sourceId: id } });
      }
      const bytesOf = async (i: number) => {
        const { id } = await vfs.get(ADMIN_ACCESS, `${drop}/regions/manual-${i}/image.avif`);
        return join(root, id.slice(-2), id);
      };
      await Deno.remove(await bytesOf(1));
      await Deno.truncate(await bytesOf(2), 1);
      await vfs.update(ADMIN_ACCESS, `${drop}/regions/manual-3/image.avif`, { attrs: { size: 0, lostAt: '2026-12-01T10:00:00Z', lostSize: 4 } });

      const result = await client.execJson<MergeDuplicatesResult>(`merge-duplicates ${keep} ${drop}`);
      assertEquals([result.merged, result.trashed], [['faces'], 1]);

      const { id } = await vfs.get(ADMIN_ACCESS, keep);
      for (const [i, name] of names.entries()) {
        const region = await vfs.get<RegionAttrs>(ADMIN_ACCESS, `${keep}/regions/manual-${i}`);
        assertEquals([region.attrs.atSeconds, region.attrs.appearances], [i, [[i, i + 1]]]);
        const { attrs } = await vfs.get(ADMIN_ACCESS, `${keep}/regions/manual-${i}/image.avif`);
        assertEquals([name, attrs.size, attrs.sourceId, !!attrs.lostAt], [name, name === 'kept' ? 4 : 0, id, name !== 'kept']);
      }
      assert((await client.execString('face-crops-scan -n -v', { json: false })).split('\n').includes(keep));
    });

    await t.step('the kept file joins the library albums a drop was in, and their covers', async () => {
      const other = `${ALBUMS_ROOT}/other`;
      const linking = `${ALBUMS_ROOT}/linking`;
      await cmd.shouldSucceed(`album create ${other}`);
      await cmd.shouldSucceed(`album create ${linking}`);
      await file(`${other}/twin.jpg`);
      await file(`${LAKE}/main.jpg`);
      await file(`${LAKE}/elsewhere.jpg`);
      await client.execJson<AlbumAddResult>(`album add ${linking} ${other}/twin.jpg ${LAKE}/elsewhere.jpg`);
      await cmd.shouldSucceed(`album set ${linking} cover ${other}/twin.jpg`);

      const result = await client.execJson<MergeDuplicatesResult>(`merge-duplicates ${LAKE}/main.jpg ${other}/twin.jpg`);
      assertEquals(result.merged, ['albums']);

      const targets = async (album: string) =>
        Object.fromEntries(
          (await vfs.children(ADMIN_ACCESS, album, { follow: false })).filter((entry) => entry.node.props.softlink).map((entry) => [entry.name, entry.node.props.softlink]),
        );
      assertEquals(await targets(other), { 'main.jpg': `${LAKE}/main.jpg` });
      assertEquals(await targets(linking), { 'coverPhoto': `${LAKE}/main.jpg`, 'elsewhere.jpg': `${LAKE}/elsewhere.jpg`, 'main.jpg': `${LAKE}/main.jpg` });
    });

    await t.step('a suggested album holding a drop gets the staged kept file instead, still unpinned', async () => {
      for (const name of ['keep.jpg', 'drop.jpg', 'other.jpg']) await file(`${STAGED}/${name}`);
      const albums = suggestionsOf(`${STAGED}/drop.jpg`)!;
      await client.exec(`mkdir -p ${albums}`);
      const idOf = async (name: string) => (await vfs.get(ADMIN_ACCESS, `${STAGED}/${name}`)).id;
      const link = (name: string, target: string) => ({ type: 'softlink', name, props: { mode: 0o777, softlink: `${STAGED}/${target}` } });
      const meta: AutoAlbumMeta = {
        timeStart: '2026-03-01T10:00:00Z',
        timeEnd: '2026-03-01T12:00:00Z',
        memberKey: memberKeyOf([await idOf('drop.jpg'), await idOf('other.jpg')]),
        memberCount: 2,
        generatedName: 'A walk',
        generatedAt: '2026-03-02T00:00:00Z',
        generatedBy: 'test',
      };
      await vfs.createTree(ADMIN_ACCESS, albums, [{
        type: 'album',
        name: 'walk',
        attrs: { origin: AUTO_ORIGIN, name: 'A walk', autoAlbum: meta },
        children: [link('drop.jpg', 'drop.jpg'), link('other.jpg', 'other.jpg'), link('coverPhoto', 'drop.jpg')],
      }]);

      const result = await client.execJson<MergeDuplicatesResult>(`merge-duplicates ${STAGED}/keep.jpg ${STAGED}/drop.jpg`);
      assertEquals(result.trashed, 1);

      const children = await vfs.children(ADMIN_ACCESS, `${albums}/walk`);
      const targets = Object.fromEntries(children.map((child) => [child.name, child.node.props.softlink]));
      assertEquals(targets, { 'coverPhoto': `${STAGED}/keep.jpg`, 'keep.jpg': `${STAGED}/keep.jpg`, 'other.jpg': `${STAGED}/other.jpg` });
      const album = await vfs.get<{ name: string; autoAlbum: AutoAlbumMeta }>(ADMIN_ACCESS, `${albums}/walk`);
      assertEquals(album.attrs.autoAlbum.memberKey, memberKeyOf([await idOf('keep.jpg'), await idOf('other.jpg')]));
      assertEquals(album.attrs.autoAlbum.memberCount, 2);
      assertEquals(isUserEdited(album.attrs, [await idOf('keep.jpg'), await idOf('other.jpg')]), false);
    });

    await t.step("a drop's paired sidecar goes over to a kept file that has none, which is dated by it again", async () => {
      for (const name of ['sidecar-keep.jpg', 'sidecar-drop.jpg', 'sidecar-edited.jpg']) await file(`${STAGED}/${name}`);
      await vfs.update(ADMIN_ACCESS, `${STAGED}/sidecar-keep.jpg`, { attrs: { indexedAt: '2026-10-18T00:00:00Z' } });
      const drop = await vfs.get(ADMIN_ACCESS, `${STAGED}/sidecar-drop.jpg`);
      await vfs.create(ADMIN_ACCESS, 'file', `${STAGED}/sidecar-drop.jpg`, 'sidecar', {
        attrs: { mimetype: 'application/json', sourceId: drop.id, sidecar: { kind: 'takeout', takenAt: '2019-06-01T12:34:56Z', pairedAt: '2026-10-18T00:00:00Z' } },
      });
      // An edited copy sharing the drop's sidecar follows it.
      await cmd.shouldSucceed(`ln -s ${STAGED}/sidecar-drop.jpg/sidecar ${STAGED}/sidecar-edited.jpg/sidecar`);

      const dry = await client.execJson<MergeDuplicatesResult>(`merge-duplicates ${STAGED}/sidecar-keep.jpg ${STAGED}/sidecar-drop.jpg --dry-run`);
      assertEquals(dry.merged, ['sidecar']);
      const result = await client.execJson<MergeDuplicatesResult>(`merge-duplicates ${STAGED}/sidecar-keep.jpg ${STAGED}/sidecar-drop.jpg`);
      assertEquals(result.merged, ['sidecar']);
      const keep = await vfs.get(ADMIN_ACCESS, `${STAGED}/sidecar-keep.jpg`);
      assertEquals((await vfs.get(ADMIN_ACCESS, `${STAGED}/sidecar-keep.jpg/sidecar`)).attrs.sourceId, keep.id);
      assertEquals([keep.attrs.takenAt, keep.attrs.takenAtSource], ['2019-06-01T12:34:56Z', 'sidecar']);
      const shared = await vfs.get(ADMIN_ACCESS, `${STAGED}/sidecar-edited.jpg/sidecar`, { follow: false, readlink: true });
      assertEquals(shared.props.softlink, `${STAGED}/sidecar-keep.jpg/sidecar`);
    });

    await t.step('who took it and the place it was linked to by hand go over, but not a place its point gave it', async () => {
      const [pier, mill] = [`${LOCATIONS_ROOT}/pier`, `${LOCATIONS_ROOT}/mill`];
      await cmd.shouldSucceed(`mkdir -p ${LOCATIONS_ROOT} && mknode -t location ${pier} && mknode -t location ${mill}`);
      const link = (path: string, softlink: string, attrs: Record<string, unknown> = {}) =>
        vfs.create(ADMIN_ACCESS, 'softlink', path, 'location', { props: { mode: 0o777, softlink }, attrs });
      const leadsTo = async (path: string) => (await vfs.get(ADMIN_ACCESS, path, { follow: false })).props.softlink;
      for (const name of ['took-keep.jpg', 'took-drop.jpg', 'own-keep.jpg', 'own-drop.jpg', 'shape-drop.jpg']) await file(`${LAKE}/${name}`);
      for (const drop of ['took-drop.jpg', 'own-drop.jpg']) {
        await cmd.shouldSucceed(`file-set-photographer ${LAKE}/${drop} ${PEOPLE_ROOT}/anna`);
        await link(`${LAKE}/${drop}`, pier);
      }
      await link(`${LAKE}/took-keep.jpg`, mill, { linkSource: 'shape' });
      const taken = await client.execJson<MergeDuplicatesResult>(`merge-duplicates ${LAKE}/took-keep.jpg ${LAKE}/took-drop.jpg`);
      assertEquals(taken.merged, ['place', 'photographer']);
      assertEquals([await leadsTo(`${LAKE}/took-keep.jpg/photographer`), await leadsTo(`${LAKE}/took-keep.jpg/location`)], [`${PEOPLE_ROOT}/anna`, pier]);

      await cmd.shouldSucceed(`file-set-photographer ${LAKE}/own-keep.jpg ${PEOPLE_ROOT}/bertil`);
      await link(`${LAKE}/own-keep.jpg`, mill);
      await link(`${LAKE}/shape-drop.jpg`, pier, { linkSource: 'shape' });
      assertEquals((await client.execJson<MergeDuplicatesResult>(`merge-duplicates ${LAKE}/own-keep.jpg ${LAKE}/own-drop.jpg`)).merged, []);
      assertEquals([await leadsTo(`${LAKE}/own-keep.jpg/photographer`), await leadsTo(`${LAKE}/own-keep.jpg/location`)], [`${PEOPLE_ROOT}/bertil`, mill]);
      await file(`${LAKE}/unplaced.jpg`);
      assertEquals((await client.execJson<MergeDuplicatesResult>(`merge-duplicates ${LAKE}/unplaced.jpg ${LAKE}/shape-drop.jpg`)).merged, []);
    });

    await t.step('the camera and the text language somebody said of a drop go over, and none of its own is overwritten', async () => {
      const [box, folding] = [`${CAMERAS_ROOT}/box`, `${CAMERAS_ROOT}/folding`];
      await cmd.shouldSucceed(`mkdir -p ${CAMERAS_ROOT} && mknode -t camera ${box} --as name=Box && mknode -t camera ${folding} --as name=Folding`);
      for (const name of ['shot-keep.jpg', 'shot-drop.jpg', 'shot-own.jpg', 'shot-also.jpg']) await file(`${LAKE}/${name}`);
      for (const drop of ['shot-drop.jpg', 'shot-also.jpg']) {
        await cmd.shouldSucceed(`camera-link --camera ${box} ${LAKE}/${drop} && file-set-text-language ${LAKE}/${drop} sv`);
      }
      await cmd.shouldSucceed(`camera-link --camera ${folding} ${LAKE}/shot-own.jpg && file-set-text-language ${LAKE}/shot-own.jpg de`);
      const said = async (name: string) => {
        const { cameraPath, ocrLanguageManual } = await attrs(`${LAKE}/${name}`);
        return [cameraPath, ocrLanguageManual];
      };
      assertEquals((await client.execJson<MergeDuplicatesResult>(`merge-duplicates ${LAKE}/shot-keep.jpg ${LAKE}/shot-drop.jpg`)).merged, ['camera', 'language']);
      assertEquals(await said('shot-keep.jpg'), [box, 'sv']);
      assertEquals((await client.execJson<MergeDuplicatesResult>(`merge-duplicates ${LAKE}/shot-own.jpg ${LAKE}/shot-also.jpg`)).merged, []);
      assertEquals(await said('shot-own.jpg'), [folding, 'de']);
    });

    await t.step('the files kept under a drop go over, but for those the kept file has, shared as it is', async () => {
      const raw = (path: string, name: string, sha256: string) =>
        vfs.createTree(ADMIN_ACCESS, path, [{
          type: 'directory',
          name: 'versions',
          children: [{ type: 'file', name, props: { mode: 0o600 }, attrs: { mimetype: 'image/x-canon-cr2', sourceId: 'before', frozen: true, sha256 } }],
        }]);
      for (const name of ['raw-keep.jpg', 'raw-one.jpg', 'raw-two.jpg', 'raw-three.jpg']) await file(`${LAKE}/${name}`);
      await vfs.update(ADMIN_ACCESS, `${LAKE}/raw-keep.jpg`, { props: { mode: 0o640 } });
      await raw(`${LAKE}/raw-one.jpg`, 'IMG_0001.CR2', 'aa');
      await raw(`${LAKE}/raw-two.jpg`, 'IMG_0001.CR2', 'bb');
      await raw(`${LAKE}/raw-three.jpg`, 'copy.CR2', 'aa');
      const result = await client.execJson<MergeDuplicatesResult>(`merge-duplicates ${LAKE}/raw-keep.jpg ${LAKE}/raw-one.jpg ${LAKE}/raw-two.jpg ${LAKE}/raw-three.jpg`);
      assertEquals(result.merged, ['versions']);
      const { id } = await vfs.get(ADMIN_ACCESS, `${LAKE}/raw-keep.jpg`);
      const under = await vfs.children<{ sha256?: string; sourceId?: string }>(ADMIN_ACCESS, `${LAKE}/raw-keep.jpg/versions`);
      assertEquals(
        under.map(({ name, node }) => [name, node.attrs.sha256, node.attrs.sourceId, node.props.mode]).sort(),
        [['IMG_0001 (2).CR2', 'bb', id, 0o640], ['IMG_0001.CR2', 'aa', id, 0o640]],
      );
    });
  } finally {
    client.close();
    await testCtx.teardown();
    await Deno.remove(root, { recursive: true });
  }
});
