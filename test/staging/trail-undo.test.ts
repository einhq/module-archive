/**
 * A filing into an album that is there, undone by the audit trail alone (`staging undo`): the
 * inbox, its groups, the album and what links to the photos are as before. An undo stopped after any
 * of its writes and run again ends where one that was not stopped does, whoever runs it, into a shared
 * album and a hidden one. What was changed since stays as it is, and is reported.
 */
import { ALBUMS_ROOT } from '@archive/paths';
import type { AlbumAddResult } from '@archive/media/api';
import type { StagingDiscardResult, StagingUndoResult } from '@archive/staging/api';
import { type AutoAlbumMeta, isUserEdited } from '@archive/staging/auto-album';
import { isHiddenMode } from '@ein/client';
import { assert, assertEquals, assertStringIncludes } from '@std/assert';
import { ADMIN_ACCESS, createTestContext, type ShellClient, testCommands } from '@ein/testing';
import { listing, makeGroup, readMembers, stagePhotos } from './decisions-fixture.ts';
import { stoppedAfter } from './audited-store.ts';

const testCtx = createTestContext({ modules: ['archive'] });

const STAGING = '/home/anna/staging';
const BATCH = `${STAGING}/files/inbox/upload-2019-06-14`;
const GROUPS = `${STAGING}/albums/inbox`;

Deno.test({ name: 'a filing undone by the audit trail', sanitizeResources: false, sanitizeOps: false }, async (t) => {
  const { vfs } = await testCtx.setup();
  const admin: ShellClient = await testCtx.server.createShellClient();
  const clients: ShellClient[] = [admin];
  const cmd = testCommands(admin);
  try {
    await cmd.shouldSucceed('group-exists users || group-create users --gid 1002');
    await cmd.shouldSucceed('user-create anna --uid 3400 && user-passwd anna --new-password secret1 && staging init --user anna');
    await cmd.shouldSucceed(`mkdir -p ${ALBUMS_ROOT} && chmod 777 ${ALBUMS_ROOT}`);
    const anna = await testCtx.server.createShellClient({ username: 'anna', password: 'secret1' });
    clients.push(anna);
    const asAnna = testCommands(anna);
    await asAnna.shouldSucceed(`hidden on --password=secret1 && mkdir -p ${BATCH}`);
    await cmd.shouldSucceed('hidden on --password=admin');
    const { uid, gid } = (await vfs.get(ADMIN_ACCESS, '/home/anna')).props;
    const owner = { uid, gid };

    const album = `${ALBUMS_ROOT}/Harbour`;
    await asAnna.shouldSucceed(`mknode -t album ${album} && access-set ${album} --mode=0755 -m g:users:rx && album-span ${album}`);
    await asAnna.shouldSucceed(`mknode -t album ${ALBUMS_ROOT}/Favourites`);

    const lake = await stagePhotos(vfs, BATCH, 'lake', 4, owner);
    const pier = await stagePhotos(vfs, BATCH, 'pier', 2, owner);
    const folder = `${BATCH}/reef`;
    await asAnna.shouldSucceed(`mkdir ${folder} && chmod 0700 ${folder}`);
    const [coral] = await stagePhotos(vfs, folder, 'coral', 1, owner);
    await vfs.createTree(ADMIN_ACCESS, lake[0], [{ type: 'directory', name: 'thumbnails', props: { ...owner, mode: 0o750 } }]);
    await asAnna.shouldSucceed(`chmod 0600 ${coral} && access-set ${lake[1]} -m g:users:r`);
    await asAnna.shouldSucceed(`ln -s ${lake[0]} ${ALBUMS_ROOT}/Favourites/best.jpg`);
    // One group goes whole, one keeps a photo and loses its cover, and one is left alone.
    await makeGroup(vfs, `${GROUPS}/2019-06-14`, 'Pier', pier, owner);
    await makeGroup(vfs, `${GROUPS}/2019-06-15`, 'Lake weekend', lake, owner);
    await makeGroup(vfs, `${GROUPS}/2019-06-16`, 'Late', [lake[3]], owner);
    const filing = [...lake.slice(0, 3), ...pier, folder];

    /** Everything a filing or its undo could change; a link or a group made again has another id. */
    const state = async () => {
      const without = (rows: Awaited<ReturnType<typeof listing>>) => rows.map(({ id, ...row }) => row.type === 'file' || row.type === 'directory' ? { id, ...row } : row);
      const groups = await listing(vfs, GROUPS);
      return {
        inbox: without(await listing(vfs, BATCH)),
        under: [await listing(vfs, lake[0]), await listing(vfs, folder)],
        groups: without(groups),
        members: Object.fromEntries(await Promise.all(groups.map(async (group) => [group.name, without(await listing(vfs, `${GROUPS}/${group.name}`))]))),
        library: await listing(vfs, ALBUMS_ROOT),
        album: await listing(vfs, album),
        // A link that is hidden no more has the group of its folder, whatever it had (`matchLinkAccess`).
        favourites: (await listing(vfs, `${ALBUMS_ROOT}/Favourites`)).map(({ gid: _, ...row }) => row),
      };
    };
    const file = async (by = anna) => {
      const { journal } = await by.execJson<AlbumAddResult>(`album add ${album} ${filing.join(' ')}`);
      assertEquals((await listing(vfs, BATCH)).map((row) => row.name), ['lake-3.jpg']);
      return journal![0];
    };
    const undo = (entry: string, by = anna) => by.execJson<StagingUndoResult>(`staging undo ${entry}${by === admin ? ' --user anna' : ''}`);

    await t.step("every write of a filing has its id, but for the server's own state", async () => {
      const [mark] = await vfs.audit(ADMIN_ACCESS, { limit: 1 });
      const before = await state();
      const entry = await file();
      const { id } = await vfs.get(ADMIN_ACCESS, `${STAGING}/journal/${entry}`);
      const [made] = await vfs.audit(ADMIN_ACCESS, { nodeId: id, op: 'create' });
      assert(made.decision);
      const records = await vfs.audit(ADMIN_ACCESS, { after: mark.id, limit: 1000 });
      // The album's times and count are what the photos in it make them, found again after the undo.
      const others = records.filter((record) => record.decision !== made.decision && !record.path.startsWith('/var/'));
      assertEquals(others.map((record) => [record.op, record.path, Object.keys(record.attrs ?? {}).sort()]), [['update', album, ['mediaCount', 'timeEnd', 'timeStart']]]);
      assertEquals((await undo(entry)).failed, []);
      assertEquals(await state(), before);
    });

    for (const [who, by] of [['her', anna], ['an administrator', admin]] as const) {
      for (const hidden of [false, true]) {
        await t.step(`stopped after each write and run again by ${who}, out of a ${hidden ? 'hidden' : 'shared'} album`, async () => {
          if (hidden) await asAnna.shouldSucceed(`access-set ${album} --hide`);
          const before = await state();
          const whole = await file();
          if (hidden) assert(isHiddenMode((await vfs.get(ADMIN_ACCESS, `${album}/lake-0.jpg`)).props.mode));
          const writes = await stoppedAfter(vfs, Infinity, () => undo(whole, by));
          assertEquals(await state(), before);
          assert(writes > 5, `${writes} writes`);
          for (let after = 1; after <= writes; after++) {
            const entry = await file();
            assertEquals(await stoppedAfter(vfs, after, () => undo(entry, by)), after);
            const { attrs } = await vfs.get<{ stagingJournal: { undoneAt?: string } }>(ADMIN_ACCESS, `${STAGING}/journal/${entry}`);
            if (attrs.stagingJournal.undoneAt === undefined) assertEquals((await undo(entry, by)).failed, [], `stopped after ${after} of ${writes}`);
            assertEquals(await state(), before, `stopped after ${after} of ${writes}`);
            assert((await vfs.get<{ stagingJournal: { undoneAt?: string } }>(ADMIN_ACCESS, `${STAGING}/journal/${entry}`)).attrs.stagingJournal.undoneAt);
          }
          if (hidden) await asAnna.shouldSucceed(`access-set ${album} --unhide`);
        });
      }
    }

    for (const hidden of [false, true]) {
      await t.step(`a filing into a ${hidden ? 'hidden' : 'shared'} album stopped after each of its writes is undone`, async () => {
        if (hidden) await asAnna.shouldSucceed(`access-set ${album} --hide`);
        const before = await state();
        const entries = async () => new Set((await listing(vfs, `${STAGING}/journal`)).map((row) => row.name));
        for (let after = 2;; after++) {
          const had = await entries();
          const made = await stoppedAfter(vfs, after, () => file());
          const [entry] = (await entries()).difference(had);
          const { failed } = await undo(entry);
          assertEquals(failed, [], `stopped after ${after}`);
          assertEquals(await state(), before, `stopped after ${after}`);
          if (made < after) break;
        }
        if (hidden) await asAnna.shouldSucceed(`access-set ${album} --unhide`);
      });
    }

    await t.step('what was changed since stays, and is reported', async () => {
      const before = await state();
      const entry = await file();
      await asAnna.shouldSucceed(`mv ${album}/lake-1.jpg ${ALBUMS_ROOT}/Favourites/lake-1.jpg && chmod 0644 ${album}/lake-2.jpg`);
      const { failed } = await undo(entry);
      assertEquals(failed.map((failure) => failure.files), [[`${ALBUMS_ROOT}/Favourites/lake-1.jpg`], [`${lake[2]} (sharing)`]]);
      assertEquals((await vfs.get(ADMIN_ACCESS, lake[2])).props.mode & 0o777, 0o644);
      // The group has what came back, and is still the organizer's.
      const group = await vfs.get<{ autoAlbum: AutoAlbumMeta }>(ADMIN_ACCESS, `${GROUPS}/2019-06-15`);
      const members = await readMembers(vfs, `${GROUPS}/2019-06-15`);
      assertEquals(members.toSorted(), [lake[0], lake[2], lake[3]]);
      const ids = await Promise.all(members.map(async (member) => (await vfs.get(ADMIN_ACCESS, member)).id));
      assertEquals([isUserEdited(group.attrs, ids), group.attrs.autoAlbum.memberCount], [false, 3]);
      assertEquals((await state()).members['2019-06-14'], before.members['2019-06-14']);
      await asAnna.shouldSucceed(`mv ${ALBUMS_ROOT}/Favourites/lake-1.jpg ${lake[1]}`);
    });

    await t.step('what was moved out of a filed folder since keeps what it has', async () => {
      const entry = await file();
      const moved = `${ALBUMS_ROOT}/Favourites/coral-0.jpg`;
      await asAnna.shouldSucceed(`mv ${album}/reef/coral-0.jpg ${moved}`);
      const { props } = await vfs.get(ADMIN_ACCESS, moved);
      const { failed } = await undo(entry);
      assertEquals(failed.map((failure) => failure.files), [[moved]]);
      assertEquals((await vfs.get(ADMIN_ACCESS, moved)).props, props);
      await asAnna.shouldSucceed(`mv ${moved} ${coral} && chmod 0600 ${coral}`);
    });

    await t.step('a mode set by hand on what a filed folder holds stays, out of a hidden album too', async () => {
      await asAnna.shouldSucceed(`access-set ${album} --hide`);
      const entry = await file();
      await asAnna.shouldSucceed(`access-set ${album}/reef/coral-0.jpg --unhide && chmod 0400 ${album}/reef/coral-0.jpg`);
      const { failed } = await undo(entry);
      assertEquals(failed.length, 1);
      assertEquals((await vfs.get(ADMIN_ACCESS, coral)).props.mode, 0o400);
      await asAnna.shouldSucceed(`access-set ${album} --unhide`);
      await vfs.update(ADMIN_ACCESS, coral, { props: { gid, mode: 0o600, acl: [] } });
    });

    await t.step('the entry of a filing or a discard is only the listing: no plan in it, and no record of the server beside its groups', async () => {
      const [plain] = await stagePhotos(vfs, BATCH, 'plain', 1, owner);
      const { journal } = await anna.execJson<AlbumAddResult>(`album add ${album} ${plain}`);
      await undo(journal![0]);
      const discarded = await anna.execJson<StagingDiscardResult>(`staging discard ${plain}`);
      for (const entry of [journal![0], discarded.journal!]) {
        const path = `${STAGING}/journal/${entry}`;
        const { id, attrs } = await vfs.get<{ size: number }>(ADMIN_ACCESS, path);
        assertEquals([attrs.size, await vfs.exists(ADMIN_ACCESS, `/var/lib/archive/filed/${id}`)], [0, false]);
      }
      await undo(discarded.journal!);
      await asAnna.shouldSucceed(`rm ${plain}`);
    });

    await t.step('a photo filed again after a filing was cut off keeps its place and sharing', async () => {
      const [twice] = await stagePhotos(vfs, BATCH, 'twice', 1, owner);
      const add = () => anna.execJson<AlbumAddResult>(`album add ${album} ${twice}`);
      const had = new Set((await listing(vfs, `${STAGING}/journal`)).map((row) => row.name));
      // The entry, the server's record of its groups, in two writes, and the photo's sharing: not yet its move.
      await stoppedAfter(vfs, 4, add);
      const [cut] = new Set((await listing(vfs, `${STAGING}/journal`)).map((row) => row.name)).difference(had);
      assertEquals((await vfs.get(ADMIN_ACCESS, twice)).props.mode & 0o777, 0o755);
      await add();
      const { props } = await vfs.get(ADMIN_ACCESS, `${album}/twice-0.jpg`);
      const { failed } = await undo(cut);
      assertEquals(failed.map((failure) => failure.files), [[`${album}/twice-0.jpg`]]);
      assertEquals((await vfs.get(ADMIN_ACCESS, `${album}/twice-0.jpg`)).props, props);
      await asAnna.shouldSucceed(`rm ${album}/twice-0.jpg`);
    });

    await t.step('another name the file has stays where it is', async () => {
      const [twin] = await stagePhotos(vfs, BATCH, 'twin', 1, owner);
      await asAnna.shouldSucceed(`ln ${twin} ${ALBUMS_ROOT}/Favourites/kept.jpg`);
      const { journal } = await anna.execJson<AlbumAddResult>(`album add ${album} ${twin}`);
      await asAnna.shouldSucceed(`mv ${album} ${ALBUMS_ROOT}/Quay`);
      const { failed, restoredFiles } = await undo(journal![0]);
      assertEquals([restoredFiles, failed.length], [0, 1]);
      assert(await vfs.exists(ADMIN_ACCESS, `${ALBUMS_ROOT}/Favourites/kept.jpg`));
      assert(await vfs.exists(ADMIN_ACCESS, `${ALBUMS_ROOT}/Quay/twin-0.jpg`));
      await asAnna.shouldSucceed(`mv ${ALBUMS_ROOT}/Quay ${album} && rm ${album}/twin-0.jpg ${ALBUMS_ROOT}/Favourites/kept.jpg`);
    });

    await t.step('the older of two filings from one group gives the group its own back', async () => {
      const path = `${GROUPS}/2019-06-17`;
      const wood = await stagePhotos(vfs, BATCH, 'wood', 4, owner);
      await makeGroup(vfs, path, 'Wood', wood, owner);
      const first = (await anna.execJson<AlbumAddResult>(`album add ${album} ${wood[0]}`)).journal![0];
      const second = (await anna.execJson<AlbumAddResult>(`album add ${album} ${wood[1]}`)).journal![0];
      const kept = async (members: string[]) => {
        const group = await vfs.get<{ autoAlbum: AutoAlbumMeta }>(ADMIN_ACCESS, path);
        const linked = await readMembers(vfs, path);
        assertEquals(linked.toSorted(), members);
        const ids = await Promise.all(linked.map(async (member) => (await vfs.get(ADMIN_ACCESS, member)).id));
        assertEquals([isUserEdited(group.attrs, ids), group.attrs.autoAlbum.memberCount], [false, members.length]);
      };
      assertEquals((await undo(first)).failed, []);
      await kept([wood[0], wood[2], wood[3]]);
      assertEquals((await undo(second)).failed, []);
      await kept(wood);
    });

    await t.step('a file moved again after an undo was cut off is reported', async () => {
      const [again] = await stagePhotos(vfs, BATCH, 'again', 1, owner);
      const { journal } = await anna.execJson<AlbumAddResult>(`album add ${album} ${again}`);
      await stoppedAfter(vfs, 1, () => undo(journal![0]));
      const elsewhere = `${STAGING}/files/inbox/again.jpg`;
      await asAnna.shouldSucceed(`mv ${again} ${elsewhere}`);
      assertEquals((await undo(journal![0])).failed.map((failure) => failure.files), [[elsewhere]]);
    });

    await t.step('what the album has stays when its files do', async () => {
      const [last] = await stagePhotos(vfs, BATCH, 'last', 1, owner);
      const { journal } = await anna.execJson<AlbumAddResult>(`album add ${album} ${last}`);
      await cmd.shouldSucceed(`chown admin ${album} && access-set ${album} --mode=0755 -m g:users:rx`);
      const before = await vfs.get(ADMIN_ACCESS, album);
      assertStringIncludes((await anna.exec(`staging undo ${journal![0]}`)).error ?? '', 'no file could be moved back');
      assertEquals((await vfs.get(ADMIN_ACCESS, album)).attrs, before.attrs);
      await cmd.shouldSucceed(`chown anna ${album}`);
      assertEquals((await undo(journal![0])).failed, []);
    });

    await t.step('what someone else decided is undone as far as the caller may go, and nothing else', async () => {
      await cmd.shouldSucceed('user-create bob --uid 3500 && user-passwd bob --new-password secret2');
      const [late] = await stagePhotos(vfs, BATCH, 'late', 1, owner);
      const closed = `${ALBUMS_ROOT}/Closed`;
      await cmd.shouldSucceed(`mknode -t album ${closed} && chmod 0755 ${closed}`);
      const { journal } = await admin.execJson<AlbumAddResult>(`album add ${closed} ${late}`);
      assertStringIncludes((await anna.exec(`staging undo ${journal![0]}`)).error ?? '', 'no file could be moved back');
      assertEquals(await vfs.exists(ADMIN_ACCESS, late), false);
      // Nothing was undone, so an administrator still can.
      assertEquals((await undo(journal![0], admin)).failed, []);
      assertEquals((await vfs.get(ADMIN_ACCESS, late)).props.mode & 0o777, 0o640);

      // Nor does an administrator undo for her, by a link in her journal to someone else's entry.
      const bob = await testCtx.server.createShellClient({ username: 'bob', password: 'secret2' });
      clients.push(bob);
      await cmd.shouldSucceed('staging init --user bob');
      const { uid, gid } = (await vfs.get(ADMIN_ACCESS, '/home/bob')).props;
      const [bobs] = await stagePhotos(vfs, '/home/bob/staging/files/inbox', 'bobs', 1, { uid, gid });
      await testCommands(bob).shouldSucceed(`mknode -t album ${ALBUMS_ROOT}/Bobs`);
      const entry = (await bob.execJson<AlbumAddResult>(`album add ${ALBUMS_ROOT}/Bobs ${bobs}`)).journal![0];
      await asAnna.shouldSucceed(`ln -s /home/bob/staging/journal/${entry} ${STAGING}/journal/${entry}`);
      assert(!(await admin.exec(`staging undo ${entry} --user anna`)).success);
      assert(await vfs.exists(ADMIN_ACCESS, `${ALBUMS_ROOT}/Bobs/bobs-0.jpg`));
    });
  } finally {
    for (const client of clients) client.close();
    await testCtx.teardown();
  }
});
