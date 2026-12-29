/**
 * The albums of a Google Photos export in a member's staging area (`takeout-album`): which photos each
 * holds is noted as its folder is paired and stays known when the copies are cleaned up, filed, dropped
 * for a look-alike or come from another part of the export; the library album made of one files what is
 * staged and links what the library has, and `staging undo` takes that back whole; and an export staged
 * before any of this was noted is read back from the audit trail (`takeout-album-repair`).
 */
import type {
  StagingJournalPage,
  StagingPromoteResult,
  StagingStatus,
  StagingUndoResult,
  TakeoutAlbumFileAnswer,
  TakeoutAlbumPage,
  TakeoutAlbumRecord,
  TakeoutAlbumRepairAnswer,
} from '@archive/staging/api';
import type { AlbumUndoResult, MediaSidecarsAnswer, MergeDuplicatesResult } from '@archive/media/api';
import { ALBUMS_ROOT } from '@archive/paths';
import { ADMIN_ACCESS, createTestContext, testCommands } from '@ein/testing';
import { assertEquals } from '@std/assert';
import { listing, makeGroup } from './decisions-fixture.ts';

const testCtx = createTestContext({ modules: ['archive'] });

const CATEGORY = '/home/anna/staging/files/google-photos';
const EXPORT = `${CATEGORY}/upload-2026-10-18/Takeout/Google Photos`;
const YEAR = `${EXPORT}/Photos from 2019`;
const SUMMER = `${EXPORT}/Sommar i Exempelstad`;
/** The same album's folder in a later part of the export. */
const SUMMER_MORE = SUMMER.replace('2026-10-18', '2026-10-19');
const LARGE = `${ALBUMS_ROOT}/stora`;

const quoted = (...paths: string[]) => paths.map((path) => `'${path}'`).join(' ');

Deno.test({ name: 'the albums of a Google Photos export', sanitizeResources: false, sanitizeOps: false }, async (t) => {
  const { vfs } = await testCtx.setup();
  const admin = await testCtx.server.createShellClient();
  const cmd = testCommands(admin);
  try {
    // New albums are the archive's, shared with everyone who uses it, as a library is set up.
    await cmd.shouldSucceed('group-exists users || group-create users --gid 1002');
    await cmd.shouldSucceed(
      'user-create archive --uid 3300 && user-create anna --uid 3400 && user-passwd anna --new-password secret1 && user-create bo --uid 3500 && user-passwd bo --new-password secret2',
    );
    await cmd.shouldSucceed('config set CFG_DEFAULT_ACCESS_OWNER archive && config set CFG_DEFAULT_ACCESS_GROUP users && config set CFG_DEFAULT_ACCESS_MODE 0755');
    await cmd.shouldSucceed('staging init --user anna && staging init --user bo && staging category google-photos --create --user anna');
    await cmd.shouldSucceed(`mkdir -p ${ALBUMS_ROOT} && chmod 777 ${ALBUMS_ROOT} && mknode -t album ${LARGE} --as name='Allt från 2019' && chmod 777 ${LARGE}`);
    const anna = await testCtx.server.createShellClient({ username: 'anna', password: 'secret1' });
    const asAnna = testCommands(anna);
    const home = await vfs.get(ADMIN_ACCESS, '/home/anna');
    const owner = { uid: home.props.uid, gid: home.props.gid };

    /** A photo of the bytes `sha256`, taken at noon of `day`. */
    const photo = async (path: string, sha256: string, day = '2019-06-14', mode = 0o640) => {
      const slash = path.lastIndexOf('/');
      await vfs.createTree(ADMIN_ACCESS, path.slice(0, slash), [{
        type: 'file',
        name: path.slice(slash + 1),
        props: { ...owner, mode },
        attrs: { mimetype: 'image/jpeg', size: 10, sha256, takenAt: `${day}T12:00:00`, takenAtUtc: `${day}T10:00:00Z` },
      }]);
      return path;
    };
    const albumFile = async (folder: string, title: string, more: Record<string, unknown> = {}) => {
      await asAnna.shouldSucceed(`mkfile ${quoted(`${folder}/metadata.json`)}`);
      const handle = await vfs.open(ADMIN_ACCESS, `${folder}/metadata.json`, { mode: 'w' });
      await handle.write(new TextEncoder().encode(JSON.stringify({ title, access: 'protected', date: { timestamp: '1560000000' }, ...more })));
      await handle.close();
    };
    const recordOf = async (folder: string) => (await vfs.get<{ takeoutAlbum?: TakeoutAlbumRecord }>(ADMIN_ACCESS, `${folder}/metadata.json`)).attrs.takeoutAlbum;
    const pair = async (folder: string) => assertEquals((await admin.execJson<MediaSidecarsAnswer>(`media-sidecars ${quoted(folder)}`)).failed, []);
    const list = async (flags = '') => (await anna.execJson<TakeoutAlbumPage>(`takeout-album list ${flags}`)).albums;
    const counts = async () => {
      const status = await anna.execJson<StagingStatus>('staging status');
      return status.categories.find((category) => category.name === 'google-photos')!.takeoutAlbums;
    };
    const file = async (command: string) => {
      const answer = await anna.execJson<TakeoutAlbumFileAnswer>(`takeout-album ${command}`);
      assertEquals([answer.ok, answer.journal], [true, answer.albums.flatMap((album) => album.journal ?? [])]);
      return answer.albums[0];
    };
    const undo = async (entry: string) => {
      const undone = await anna.execJson<StagingUndoResult>(`staging undo ${entry}`);
      assertEquals([undone.undone, undone.failed], [[entry], []]);
      return undone;
    };
    /** The photos in the album at `path`, by name, each with what it links to. */
    const photosIn = async (path: string) => (await listing(vfs, path)).filter((row) => /^IMG/.test(row.name)).map((row) => [row.name, row.softlink]);

    await asAnna.shouldSucceed(`mkdir -p ${quoted(YEAR, SUMMER, SUMMER_MORE)}`);
    for (let n = 1; n <= 6; n++) await photo(`${YEAR}/IMG_${n}.jpg`, `sha-${n}`, `2019-06-1${n}`);
    for (let n = 1; n <= 4; n++) await photo(`${SUMMER}/IMG_${n}.jpg`, `sha-${n}`, `2019-06-1${n}`);
    await albumFile(YEAR, 'Photos from 2019');
    await albumFile(SUMMER, 'Sommar i Exempelstad', { description: 'Veckan vid sjön' });

    await t.step('pairing notes the photos in an album folder, and none on the folder of a year', async () => {
      await pair(`${CATEGORY}/upload-2026-10-18`);
      assertEquals((await recordOf(SUMMER))?.photos.sort(), ['sha-1', 'sha-2', 'sha-3', 'sha-4']);
      assertEquals(await recordOf(YEAR), undefined);
      assertEquals(await counts(), { open: 1, ignored: 0 });
    });

    await t.step("a later part of the export adds the photos of the album's folder there", async () => {
      await photo(`${SUMMER_MORE}/IMG_5.jpg`, 'sha-5', '2019-06-15');
      await pair(SUMMER_MORE);
      assertEquals((await recordOf(SUMMER))?.photos.sort(), ['sha-1', 'sha-2', 'sha-3', 'sha-4', 'sha-5']);
      const [album] = await list();
      assertEquals(
        [album.title, album.description, album.path, album.category, album.photos, album.staged, album.library, album.missing, album.days, album.in],
        ['Sommar i Exempelstad', 'Veckan vid sjön', SUMMER, 'google-photos', 5, 5, 0, 0, { from: '2019-06-11', to: '2019-06-15' }, undefined],
      );
    });

    await t.step('the album still has its photos once the copies in its folder are gone', async () => {
      await asAnna.shouldSucceed(`staging discard ${quoted(...[1, 2, 3, 4].map((n) => `${SUMMER}/IMG_${n}.jpg`), `${SUMMER_MORE}/IMG_5.jpg`)}`);
      const [album] = await list(quoted(CATEGORY));
      assertEquals([album.photos, album.staged, album.missing], [5, 5, 0]);
      assertEquals(album.sample, [1, 2, 3, 4, 5].map((n) => `${YEAR}/IMG_${n}.jpg`));
    });

    await t.step('a photo dropped for a look-alike is found as the one kept', async () => {
      const kept = await photo(`${YEAR}/IMG_1_large.jpg`, 'sha-1-large', '2019-06-11');
      await anna.execJson<MergeDuplicatesResult>(`merge-duplicates ${quoted(kept, `${YEAR}/IMG_1.jpg`)}`);
      assertEquals((await recordOf(SUMMER))?.same, { 'sha-1': 'sha-1-large' });
      const [album] = await list();
      assertEquals([album.photos, album.missing, album.sample[0]], [5, 0, kept]);
    });

    await photo(`${LARGE}/IMG_2.jpg`, 'sha-2', '2019-06-12', 0o644);

    await t.step('a photo the library has is told, and the album that holds it', async () => {
      const [album] = await list();
      assertEquals([album.staged, album.library, album.in?.path, album.in?.holds], [4, 1, LARGE, 1]);
    });

    await t.step('create files the staged photos, links the ones in the library, and undo takes it all back', async () => {
      const before = await listing(vfs, YEAR);
      const dry = await file(`create ${quoted(SUMMER)} --dry-run`);
      assertEquals([dry.filed, dry.linked, dry.journal, await listing(vfs, YEAR)], [4, 1, null, before]);

      const made = await file(`create ${quoted(SUMMER)}`);
      assertEquals([made.filed, made.linked, made.already, made.missing, made.failed, made.album?.title, made.album?.created], [4, 1, 0, 0, [], 'Sommar i Exempelstad', true]);
      const path = made.album!.path;
      const album = await vfs.get(ADMIN_ACCESS, path);
      assertEquals([album.attrs.description, album.props.uid, album.props.mode & 0o777], ['Veckan vid sjön', 3300, 0o755]);
      assertEquals(
        await photosIn(path),
        [['IMG_1_large.jpg', undefined], ['IMG_2.jpg', `${LARGE}/IMG_2.jpg`], ['IMG_3.jpg', undefined], ['IMG_4.jpg', undefined], ['IMG_5.jpg', undefined]],
      );
      assertEquals([await list(), await counts()], [[], { open: 0, ignored: 0 }]);
      const [entry] = (await anna.execJson<StagingJournalPage>('staging journal google-photos --limit 1')).entries;
      assertEquals(
        [entry.id, entry.action, entry.files, entry.linked, entry.summary, entry.destination?.path],
        [made.journal, 'file', 4, 1, '4 files and 1 from the library → Sommar i Exempelstad', path],
      );

      const undone = await undo(made.journal!);
      assertEquals([undone.restoredFiles, undone.unlinked], [4, 1]);
      assertEquals([await vfs.exists(ADMIN_ACCESS, path), await vfs.exists(ADMIN_ACCESS, `${LARGE}/IMG_2.jpg`)], [false, true]);
      assertEquals(await listing(vfs, YEAR), before);
      assertEquals((await list()).map((each) => each.staged), [4]);
    });

    await t.step('album undo takes back what create made, too', async () => {
      const made = await file(`create ${quoted(SUMMER)} --name 'Sjön' --access private`);
      const album = await vfs.get(ADMIN_ACCESS, made.album!.path);
      assertEquals([made.album?.title, album.props.uid, album.props.mode & 0o777], ['Sjön', owner.uid, 0o700]);
      const undone = await anna.execJson<AlbumUndoResult>(`album undo ${quoted(made.album!.path)}`);
      assertEquals([undone.restored, undone.removed, undone.failed, (await list()).length], [4, true, [], 1]);
    });

    await t.step('add puts them in an album that is there, and undo takes only those out', async () => {
      const added = await file(`add ${quoted(SUMMER, LARGE)}`);
      assertEquals([added.filed, added.linked, added.already, added.album?.created], [4, 0, 1, false]);
      assertEquals([(await photosIn(LARGE)).length, await list()], [5, []]);
      await undo(added.journal!);
      assertEquals([await photosIn(LARGE), (await list()).length], [[['IMG_2.jpg', undefined]], 1]);
    });

    await t.step('ignored it is left out, until it is brought back', async () => {
      await asAnna.shouldSucceed(`takeout-album ignore ${quoted(SUMMER)}`);
      assertEquals([await list(), (await list('--ignored')).length, await counts()], [[], 1, { open: 0, ignored: 1 }]);
      await asAnna.shouldSucceed(`takeout-album ignore ${quoted(SUMMER)} --off`);
      assertEquals([(await list()).length, await list('--ignored')], [1, []]);
    });

    await t.step("someone else's export is not theirs to list or file", async () => {
      const bo = await testCtx.server.createShellClient({ username: 'bo', password: 'secret2' });
      for (const command of [`list ${quoted(CATEGORY)}`, 'list --user anna', `create ${quoted(SUMMER)}`, `ignore ${quoted(SUMMER)}`]) {
        await testCommands(bo).shouldFailWith(`takeout-album ${command}`, "cannot access staging for 'anna'");
      }
      bo.close();
    });

    await t.step('an album whose photos are all in the library is one of links, and undo deletes it', async () => {
      const autumn = `${EXPORT}/Höst`;
      await asAnna.shouldSucceed(`mkdir -p ${quoted(autumn)}`);
      await photo(`${autumn}/IMG_2.jpg`, 'sha-2', '2019-06-12');
      await albumFile(autumn, 'Höst', { date: { timestamp: '1570000000' } });
      await pair(autumn);
      assertEquals((await list()).map((album) => album.title), ['Höst', 'Sommar i Exempelstad'], 'the newest first');
      const first = await anna.execJson<TakeoutAlbumPage>('takeout-album list --limit 1');
      const next = await anna.execJson<TakeoutAlbumPage>(`takeout-album list --limit 1 --cursor ${first.cursor}`);
      assertEquals([first.albums[0].title, next.albums[0].title, next.cursor], ['Höst', 'Sommar i Exempelstad', null]);

      const made = await file(`create ${quoted(autumn)}`);
      assertEquals([made.filed, made.linked], [0, 1]);
      const undone = await undo(made.journal!);
      assertEquals([undone.restoredFiles, undone.unlinked, await vfs.exists(ADMIN_ACCESS, made.album!.path)], [0, 1, false]);
      await asAnna.shouldSucceed(`takeout-album ignore ${quoted(autumn)}`);
    });

    await t.step('filing the group Sort made of its folder settles the album once all of it is there', async () => {
      const folder = `${EXPORT}/Midsommar`;
      await asAnna.shouldSucceed(`mkdir -p ${quoted(folder)}`);
      const members = [await photo(`${folder}/IMG_7.jpg`, 'sha-7'), await photo(`${folder}/IMG_8.jpg`, 'sha-8')];
      await albumFile(folder, 'Midsommar');
      await pair(folder);
      const group = '/home/anna/staging/albums/google-photos/seed-midsommar';
      await makeGroup(vfs, group, 'Midsommar', members, owner);
      const { attrs } = await vfs.get<{ autoAlbum: Record<string, unknown> }>(ADMIN_ACCESS, group);
      const folderId = (await vfs.get(ADMIN_ACCESS, folder)).id;
      await vfs.update(ADMIN_ACCESS, group, { attrs: { autoAlbum: { ...attrs.autoAlbum, folderId, seed: { source: 'takeout-album', label: 'Midsommar' } } } });

      const some = await anna.execJson<StagingPromoteResult>(`staging promote ${group} --except ${quoted(members[1])}`);
      const open = (await list()).find((album) => album.title === 'Midsommar');
      assertEquals([open?.staged, open?.library, open?.in?.path], [1, 1, some.album!.path]);
      await undo(some.journal!);

      const all = await anna.execJson<StagingPromoteResult>(`staging promote ${group}`);
      assertEquals([all.moved, (await list()).some((album) => album.title === 'Midsommar')], [2, false]);
      await undo(all.journal!);
      assertEquals((await list()).some((album) => album.title === 'Midsommar'), true);
    });

    await t.step('an album none of whose photos is left cannot be made', async () => {
      const folder = `${EXPORT}/Tomt`;
      await asAnna.shouldSucceed(`mkdir -p ${quoted(folder)}`);
      await photo(`${folder}/IMG_9.jpg`, 'sha-9');
      await albumFile(folder, 'Tomt');
      await pair(folder);
      await asAnna.shouldSucceed(`staging discard ${quoted(`${folder}/IMG_9.jpg`)}`);
      await asAnna.shouldFailWith(`takeout-album create ${quoted(folder)}`, 'none of the photos of Tomt is in staging or in the library any more');
    });

    await t.step('takeout-album-repair lists what left the folders before anything was noted', async () => {
      const before = (await recordOf(SUMMER))!;
      // One of an album's photos, dropped for a larger one that got its sidecar.
      const dropped = await photo(`${EXPORT}/Midsommar/IMG_10.jpg`, 'sha-10', '2019-06-14', 0o750);
      const sourceId = (await vfs.get(ADMIN_ACCESS, dropped)).id;
      await vfs.createTree(ADMIN_ACCESS, dropped, [{
        type: 'file',
        name: 'sidecar',
        props: { ...owner, mode: 0o640 },
        attrs: { mimetype: 'application/json', size: 10, sourceId },
      }]);
      const kept = await photo(`${YEAR}/IMG_10_large.jpg`, 'sha-10-large', '2019-06-14', 0o750);
      assertEquals((await anna.execJson<MergeDuplicatesResult>(`merge-duplicates ${quoted(kept, dropped)}`)).merged.includes('sidecar'), true);
      // What an earlier version left: the album file with its title alone, and the photos gone from its folder.
      for (const name of ['Sommar i Exempelstad', 'Höst', 'Midsommar', 'Tomt']) {
        await vfs.update(ADMIN_ACCESS, `${EXPORT}/${name}/metadata.json`, { attrs: { takeoutAlbum: null, takeoutAlbumDecision: null } });
      }
      assertEquals(await list('--all'), []);
      // Its trash is emptied: what was there is known by the trail alone.
      await asAnna.shouldSucceed('trash empty');

      const dry = await admin.execJson<TakeoutAlbumRepairAnswer>('takeout-album-repair');
      assertEquals([dry.checked, dry.changed, dry.photos, dry.applied, await recordOf(SUMMER)], [4, 4, 10, false, undefined]);
      const applied = await admin.execJson<TakeoutAlbumRepairAnswer>('takeout-album-repair --apply');
      assertEquals([applied.changed, applied.photos, applied.filed, applied.failed, applied.complete], [4, 10, 0, 0, true]);
      assertEquals((await recordOf(SUMMER))?.photos.sort(), before.photos.toSorted());
      assertEquals((await recordOf(`${EXPORT}/Midsommar`))?.same, { 'sha-10': 'sha-10-large' });
      const midsummer = (await list()).find((album) => album.title === 'Midsommar');
      assertEquals([midsummer?.photos, midsummer?.missing, midsummer?.sample.includes(kept)], [3, 0, true]);
      assertEquals((await admin.execJson<TakeoutAlbumRepairAnswer>('takeout-album-repair --apply')).changed, 0, 'run again, it finds nothing to do');
    });
    anna.close();
  } finally {
    admin.close();
    await testCtx.teardown();
  }
});
