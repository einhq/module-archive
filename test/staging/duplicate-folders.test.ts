/**
 * A staging inbox's exact copies by the folders they lie in: how sets are told by folder (the pure
 * part of `@archive/staging/duplicate-folders`), `staging duplicates --by folder`, sets read by
 * their keys, and `staging dedupe --keep-in` and `--from`, which keep the photos of a row in one
 * folder and drop only one folder's copies. What cannot be done as asked is left alone and said,
 * and each call undoes as one.
 *
 * The photos are invented: files with a checksum, recorded with `duplicates --record`.
 */
import type { DuplicateFolders, DuplicatePage, DuplicateResolveResult, DuplicateWhere } from '@archive/media/api';
import { ALBUMS_ROOT } from '@archive/paths';
import type { StagingJournalPage, StagingUndoResult } from '@archive/staging/api';
import { folderSets, libraryFolders } from '@archive/staging/duplicate-folders';
import type { FoundExact } from '@archive/staging/duplicate-read';
import { ADMIN_ACCESS, createTestContext, testCommands } from '@ein/testing';
import { assert, assertEquals } from '@std/assert';

const FILES = '/home/admin/staging/files';
const INBOX = `${FILES}/inbox`;
const PHONE = `${INBOX}/old-phone`;
const CAMERA = `${PHONE}/DCIM/Camera`;
const TAKEOUT = `${INBOX}/takeout`;
const LAKE = `${TAKEOUT}/Lake weekend`;
const YEAR = `${TAKEOUT}/Photos from 2019`;

const props = { uid: 0, gid: 0, mode: 0o640, atime: 0, mtime: 0, ctime: 0 } as unknown as FoundExact['copies'][number]['props'];
const twin = (path: string, size = 100): FoundExact['copies'][number] => ({ id: path, path, attrs: { size }, props });

/** A set of the files `paths`, its original first. */
const set = (where: DuplicateWhere, [original, ...copies]: string[], size = 100): FoundExact => ({
  kind: 'exact',
  where,
  originalId: original,
  sha256: 'e',
  original: twin(original, size),
  copies: copies.map((copy) => twin(copy, size)),
});

const inInbox = (file: { path: string }) => file.path.startsWith(`${INBOX}/`);
const named = (folder: string) => folder.endsWith('Lake weekend') || folder.endsWith('Boat trip');

Deno.test('copies of library photos are told by the folder they lie in, with the albums their originals are in', () => {
  const albums = new Map([['/archive/albums/lake/a.jpg', { path: '/archive/albums/lake', name: 'Lake' }], ['/archive/albums/pier/c.jpg', {
    path: '/archive/albums/pier',
    name: 'Pier',
  }]]);
  const rows = libraryFolders(
    [
      set('library', ['/archive/albums/lake/a.jpg', `${CAMERA}/a.jpg`, `${CAMERA}/a (1).jpg`, `${PHONE}/a.jpg`]),
      set('library', ['/archive/albums/pier/c.jpg', `${CAMERA}/c.jpg`], 40),
      set('library', ['/archive/albums/loose.jpg', `${CAMERA}/d.jpg`]),
      set('library', ['/archive/albums/lake/a.jpg', `${FILES}/scans/a.jpg`]),
    ],
    inInbox,
    (id) => albums.get(id),
  );
  assertEquals(rows, [
    {
      path: CAMERA,
      files: 4,
      bytes: 340,
      albums: [{ path: '/archive/albums/lake', name: 'Lake', files: 2 }, { path: '/archive/albums/pier', name: 'Pier', files: 1 }],
      keys: ['exact:/archive/albums/lake/a.jpg', 'exact:/archive/albums/pier/c.jpg', 'exact:/archive/albums/loose.jpg'],
    },
    { path: PHONE, files: 1, bytes: 100, albums: [{ path: '/archive/albums/lake', name: 'Lake', files: 1 }], keys: ['exact:/archive/albums/lake/a.jpg'] },
  ]);
});

Deno.test('photos that lie in the same folders are one row, the folder to keep them in first', () => {
  const rows = folderSets(
    [
      set('inbox', [`${YEAR}/a.jpg`, `${LAKE}/a.jpg`]),
      set('inbox', [`${YEAR}/b.jpg`, `${LAKE}/b.jpg`], 40),
      set('inbox', [`${LAKE}/c.jpg`, `${YEAR}/c.jpg`]),
      set('inbox', [`${CAMERA}/d.jpg`, `${YEAR}/d.jpg`, `${LAKE}/IMG_9.jpg`]),
    ],
    inInbox,
    named,
  );
  assertEquals(rows.map(({ keys: _keys, ...row }) => row), [
    {
      files: 6,
      bytes: 240,
      names: 'same',
      folders: [{ path: LAKE, files: 3, sample: 'a.jpg', named: true, inScope: true }, { path: YEAR, files: 3, sample: 'a.jpg', named: false, inScope: true }],
    },
    {
      files: 3,
      bytes: 200,
      names: 'other',
      folders: [
        { path: LAKE, files: 1, sample: 'IMG_9.jpg', named: true, inScope: true },
        { path: CAMERA, files: 1, sample: 'd.jpg', named: false, inScope: true },
        { path: YEAR, files: 1, sample: 'd.jpg', named: false, inScope: true },
      ],
    },
  ]);
  assertEquals(rows[0].keys.length, 3);
});

Deno.test('of folders nobody named, the one most of the photos were staged in first is the one to keep them in', () => {
  const [row] = folderSets(
    [set('inbox', [`${CAMERA}/a.jpg`, `${YEAR}/a.jpg`]), set('inbox', [`${YEAR}/b.jpg`, `${CAMERA}/b.jpg`]), set('inbox', [`${YEAR}/c.jpg`, `${CAMERA}/c.jpg`])],
    inInbox,
    named,
  );
  assertEquals(row.folders.map((folder) => folder.path), [YEAR, CAMERA]);
});

Deno.test('a folder whose names are marked as copies is not the one to keep them in, though they were staged there first', () => {
  const [row] = folderSets(
    [
      set('inbox', [`${CAMERA}/a (1).jpg`, `${YEAR}/a.jpg`, `${PHONE}/a.jpg`]),
      set('inbox', [`${CAMERA}/b (1).jpg`, `${PHONE}/b.jpg`, `${YEAR}/b.jpg`]),
      set('inbox', [`${PHONE}/c.jpg`, `${CAMERA}/c.jpg`, `${YEAR}/c.jpg`]),
    ],
    inInbox,
    named,
  );
  assertEquals([row.names, row.folders.map((folder) => folder.path)], ['marked', [PHONE, YEAR, CAMERA]]);
});

Deno.test('a folder outside the one read keeps its file, so it comes first and every other file goes', () => {
  const [row] = folderSets([set('inbox', [`${LAKE}/a.jpg`, `${FILES}/scans/a.jpg`])], inInbox, named);
  assertEquals([row.folders.map((folder) => [folder.path, folder.inScope]), row.files, row.bytes], [[[`${FILES}/scans`, false], [LAKE, true]], 1, 100]);
});

Deno.test('photos more than once in one folder alone are a row for those only a mark tells apart, and one for the others', () => {
  const rows = folderSets(
    [
      set('inbox', [`${CAMERA}/a.jpg`, `${CAMERA}/a (1).jpg`]),
      set('inbox', [`${CAMERA}/b.jpg`, `${CAMERA}/b (1).jpg`]),
      set('inbox', [`${CAMERA}/c.jpg`, `${CAMERA}/boat.jpg`]),
    ],
    inInbox,
    named,
  );
  assertEquals(rows.map((row) => [row.names, row.keys.length, row.files, row.folders.length]), [['marked', 2, 4, 1], ['other', 1, 2, 1]]);
});

const testCtx = createTestContext({ modules: ['archive'] });

/** An invented checksum per name. */
const hash = (name: string) => name.padEnd(64, '0').slice(0, 64).replace(/[^0-9a-f]/g, 'e');

Deno.test({ name: 'staging duplicates --by folder, and dedupe by folder', sanitizeResources: false, sanitizeOps: false }, async (t) => {
  const { vfs } = await testCtx.setup();
  const client = await testCtx.server.createShellClient();
  const cmd = testCommands(client);
  const idOf = async (path: string) => (await vfs.get(ADMIN_ACCESS, path)).id;
  const keyOf = async (path: string) => `exact:${await idOf(path)}`;
  const there = (...paths: string[]) => Promise.all(paths.map((path) => vfs.exists(ADMIN_ACCESS, path)));
  const byFolder = (args = 'inbox') => client.execJson<DuplicateFolders>(`staging duplicates ${args} --by folder`);
  const dedupe = (args: string) => client.execJson<DuplicateResolveResult>(`staging dedupe inbox ${args}`);
  const summary = async () => (await client.execJson<StagingJournalPage>('staging journal inbox --limit 1')).entries[0].summary;
  const undo = async (result: DuplicateResolveResult) => {
    const undone = await client.execJson<StagingUndoResult>(`staging undo ${result.journal}`);
    assertEquals([undone.undone, undone.restoredFiles, undone.failed], [[result.journal], result.discarded, []]);
  };
  /** A media file at `path` with the checksum of `twin`, its id after every file put before it. */
  const put = async (path: string, twinOf: string, attrs: Record<string, unknown> = {}) => {
    await new Promise((resolve) => setTimeout(resolve, 2));
    const slash = path.lastIndexOf('/');
    await cmd.shouldSucceed(`mkdir -p '${path.slice(0, slash)}'`);
    await vfs.createTree(ADMIN_ACCESS, path.slice(0, slash), [{
      type: 'file',
      name: path.slice(slash + 1),
      props: { mode: 0o640 },
      attrs: { mimetype: 'image/jpeg', size: 100, sha256: hash(twinOf), width: 40, height: 30, ...attrs },
    }]);
    return path;
  };

  try {
    await cmd.shouldSucceed('staging init && staging category scans --create');
    await cmd.shouldSucceed(
      `mkdir -p ${ALBUMS_ROOT} && mknode -t album ${ALBUMS_ROOT}/lake --as name='Lake trip' && mknode -t album ${ALBUMS_ROOT}/pier --as name='Pier day'`,
    );

    const lake1 = await put(`${ALBUMS_ROOT}/lake/files/lake-1.jpg`, 'a1');
    const lake2 = await put(`${ALBUMS_ROOT}/lake/files/lake-2.jpg`, 'a2');
    const pier = await put(`${ALBUMS_ROOT}/pier/pier.jpg`, 'a3');
    const camera1 = await put(`${CAMERA}/lake-1.jpg`, 'a1', { description: 'Lake at dawn' });
    const camera2 = await put(`${CAMERA}/lake-2.jpg`, 'a2');
    const camera3 = await put(`${CAMERA}/pier.jpg`, 'a3');
    const phone1 = await put(`${PHONE}/lake-1.jpg`, 'a1');
    await put(`${CAMERA}/only-here.jpg`, 'b1');
    const year1 = await put(`${YEAR}/boat-1.jpg`, 'c1');
    const year2 = await put(`${YEAR}/boat-2.jpg`, 'c2', { labels: ['boat'] });
    const album1 = await put(`${LAKE}/boat-1.jpg`, 'c1');
    const album2 = await put(`${LAKE}/boat-2.jpg`, 'c2');
    const marked = await put(`${CAMERA}/shore (1).jpg`, 'd1');
    const plain = await put(`${CAMERA}/shore.jpg`, 'd1');
    const scan = await put(`${FILES}/scans/dock.jpg`, 'e1');
    const dock = await put(`${LAKE}/dock.jpg`, 'e1');
    await vfs.update(ADMIN_ACCESS, LAKE, { attrs: { title: 'Lake weekend' } });
    await cmd.shouldSucceed(`duplicates --record ${FILES}`);

    await t.step('every copy of the category is told by folder', async () => {
      const { library, inbox, lost, scope } = await byFolder();
      assertEquals([scope, lost], [INBOX, 0]);
      assertEquals(library, [
        {
          path: CAMERA,
          files: 3,
          holds: 6,
          bytes: 300,
          albums: [{ path: `${ALBUMS_ROOT}/lake`, name: 'Lake trip', files: 2 }, { path: `${ALBUMS_ROOT}/pier`, name: 'Pier day', files: 1 }],
          keys: [await keyOf(lake1), await keyOf(lake2), await keyOf(pier)],
        },
        // What lies in the folders under it is not in it.
        { path: PHONE, files: 1, holds: 1, bytes: 100, albums: [{ path: `${ALBUMS_ROOT}/lake`, name: 'Lake trip', files: 1 }], keys: [await keyOf(lake1)] },
      ]);
      assertEquals(inbox.map((row) => [row.folders.map((folder) => [folder.path, folder.files, folder.named, folder.inScope]), row.files, row.names]), [
        [[[LAKE, 2, true, true], [YEAR, 2, false, true]], 4, 'same'],
        [[[CAMERA, 2, false, true]], 2, 'marked'],
        [[[`${FILES}/scans`, 1, false, false], [LAKE, 1, true, true]], 1, 'same'],
      ]);
      assertEquals(inbox[0].keys.sort(), [await keyOf(year1), await keyOf(year2)].sort());
      assertEquals((await byFolder('inbox --where library')).inbox, []);
      assertEquals((await byFolder('inbox --where inbox')).library, []);
      assertEquals((await byFolder('scans')).library, []);
    });

    await t.step('sets are read by their keys, in their order, without those that are gone', async () => {
      const [first, second] = [await keyOf(year1), await keyOf(lake2)];
      const page = await client.execJson<DuplicatePage>(`staging duplicates inbox ${first} exact:01JA2B3C4D5E6F7G8H9J0K1M2N ${second} ${first}`);
      assertEquals([page.scope, page.sets.map((each) => each.key), page.cursor], [INBOX, [first, second], null]);
      assertEquals(page.sets[1].existing[0].album, { path: `${ALBUMS_ROOT}/lake`, name: 'Lake trip' });
      for (const wrong of ['--by folder', '--limit 5', '--where library', '--counts']) {
        assertEquals((await client.exec(`staging duplicates inbox ${first} ${wrong}`)).success, false, wrong);
      }
    });

    await t.step('--from drops one folder’s copies alone, and undo puts them back', async () => {
      const keys = `${await keyOf(lake1)} ${await keyOf(lake2)} ${await keyOf(pier)}`;
      const result = await dedupe(`${keys} --from '${CAMERA}'`);
      assertEquals([result.resolved, result.discarded, result.skipped], [3, 3, []]);
      assertEquals(await there(camera1, camera2, camera3, phone1, lake1), [false, false, false, true, true]);
      assertEquals(await summary(), '3 copies removed from Camera');
      assertEquals((await vfs.get(ADMIN_ACCESS, lake1)).attrs.description, 'Lake at dawn', 'what was said about a copy is said of the photo kept');
      // Asked again, there is nothing left of them in that folder.
      assertEquals((await dedupe(`${keys} --from '${CAMERA}'`)).skipped.map((skip) => skip.reason), ['changed', 'changed', 'changed']);
      await undo(result);
      assertEquals(await there(camera1, camera2, camera3), [true, true, true]);
      assertEquals((await client.exec(`staging dedupe inbox ${await keyOf(lake1)} --from ${FILES}/scans`)).success, false, 'a folder outside the category');
    });

    await t.step('--keep-in keeps every photo in the folder named, whichever was staged first', async () => {
      const keys = `${await keyOf(year1)} ${await keyOf(year2)}`;
      const dry = await dedupe(`${keys} --keep-in '${LAKE}' --dry-run`);
      assertEquals([dry.resolved, dry.discarded, dry.journal, dry.merged.map((merge) => merge.keep).sort()], [2, 2, null, [album1, album2]]);
      const result = await dedupe(`${keys} --keep-in '${LAKE}'`);
      assertEquals([result.resolved, result.discarded, result.skipped], [2, 2, []]);
      assertEquals(await there(year1, year2, album1, album2), [false, false, true, true]);
      assertEquals(await summary(), '2 copies removed, kept in Lake weekend');
      assertEquals((await vfs.get(ADMIN_ACCESS, album2)).attrs.labels, ['boat']);
      await undo(result);
      assertEquals(await there(year1, year2), [true, true]);
      const other = await dedupe(`${keys} --keep-in '${YEAR}'`);
      assertEquals(await there(year1, year2, album1, album2), [true, true, false, false]);
      await undo(other);
    });

    await t.step('in one folder alone, the file whose name has no copy’s mark is kept, though it was staged last', async () => {
      const [row] = (await byFolder()).inbox.filter((each) => each.names === 'marked');
      const result = await dedupe(`${row.keys.join(' ')} --keep-in '${CAMERA}'`);
      assertEquals([result.resolved, await there(marked, plain)], [1, [false, true]]);
      await undo(result);
    });

    await t.step('a set that cannot be kept as asked is left alone, and says why', async () => {
      const reasons = async (args: string) => (await dedupe(args)).skipped.map((skip) => skip.reason);
      assertEquals(await reasons(`${await keyOf(year1)} --keep-in '${CAMERA}'`), ['not-in-folder']);
      // The library's photo stays whatever staged one is kept.
      assertEquals(await reasons(`${await keyOf(lake2)} --keep ${await idOf(camera2)}`), ['library-stays']);
      assertEquals(await reasons(`${await keyOf(lake2)} --keep-in '${CAMERA}'`), ['library-stays']);
      // What lies in another category stays there, so the file here goes when that one is kept, and nothing when this one is.
      const kept = await dedupe(`${await keyOf(scan)} --keep-in ${FILES}/scans`);
      assertEquals([kept.discarded, await there(scan, dock)], [1, [true, false]]);
      await undo(kept);
      assertEquals(await reasons(`${await keyOf(scan)} --keep-in '${LAKE}'`), ['changed']);
      const said = await client.exec(`staging dedupe inbox ${await keyOf(year1)} --keep-in '${CAMERA}'`, { json: false });
      assert(String(said.data).includes('left alone, none of its files lies in that folder'), String(said.data));
    });

    await t.step('what makes no sense is refused', async () => {
      const key = await keyOf(year1);
      for (
        const [args, why] of [
          [`${key} --keep ${await idOf(album1)} --keep-in '${LAKE}'`, 'one at a time'],
          [`near:${await idOf(album1)} --keep-in '${LAKE}'`, 'sets of copies'],
          [`--apply --from '${LAKE}'`, '--apply'],
        ]
      ) {
        const answer = await client.exec(`staging dedupe inbox ${args}`);
        assertEquals(answer.success, false, args);
        assert(answer.error?.includes(why), answer.error);
      }
      assertEquals((await client.exec('staging duplicates inbox --by name')).success, false);
      assertEquals((await client.exec('staging duplicates inbox --by folder --near')).success, false);
    });

    await t.step('copies whose original is lost are counted apart', async () => {
      await vfs.update(ADMIN_ACCESS, pier, { attrs: { sha256: hash('zz') } });
      const { library, lost } = await byFolder();
      assertEquals([lost, library.find((row) => row.path === CAMERA)?.files], [1, 2]);
    });
  } finally {
    client.close();
    await testCtx.teardown();
  }
});
