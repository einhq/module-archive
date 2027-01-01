/**
 * Whose undos before it say to an undo that a thing was given back, so that its leaving since is a choice: those by the owner of the
 * staging area, an administrator, who made the entry or the caller. Whoever else may write in the journal can run one too: one
 * of theirs that was cut off is finished, and what they gave back and took away again is given back.
 */
import { ALBUMS_ROOT } from '@archive/paths';
import type { AlbumAddResult } from '@archive/media/api';
import { assertEquals } from '@std/assert';
import { ADMIN_ACCESS, type ShellClient, testCommands } from '@ein/testing';
import { stoppedAfter } from './audited-store.ts';
import { stagePhotos } from './decisions-fixture.ts';
import { BATCH, GROUPS, isUndone, STAGING, withLibrary } from './trail-fixture.ts';

Deno.test(
  { name: 'whose undos before it say to an undo what was given back', sanitizeResources: false, sanitizeOps: false },
  (t) =>
    withLibrary(async ({ vfs, admin, anna, signIn, cmd, asAnna, owner, lake, lakes, state, undo, entryOf }) => {
      await cmd.shouldSucceed('user-create berta --uid 3500 && user-passwd berta --new-password secret2');
      const berta = await signIn('berta', 'secret2');
      const opened = `/home/anna ${STAGING} ${STAGING}/journal ${STAGING}/files ${STAGING}/files/inbox ${BATCH} ${STAGING}/albums ${GROUPS}`;
      const album = `${ALBUMS_ROOT}/Open`;
      await asAnna.shouldSucceed(`mknode -t album ${album}`);
      const has = (path: string) => vfs.exists(ADMIN_ACCESS, path);

      /** Anna files `photo` into the open album; answers the entry. */
      const fileIt = async (photo: string) => {
        const entry = (await anna.execJson<AlbumAddResult>(`album add ${album} ${photo}`)).journal![0];
        await asAnna.shouldSucceed(`access-set ${album} -b --mode=0777 --no-recursive`);
        return entry;
      };
      /** What `by` gets of an undo of `entry` in anna's journal, which is open to everyone meanwhile, and the entry to read alone. */
      const undoneInHers = async (entry: string, by: ShellClient, then: string) => {
        await asAnna.shouldSucceed(`chmod 0777 ${opened} && chmod 0644 ${STAGING}/journal/${entry}`);
        await by.exec(`USER=anna staging undo ${entry}`);
        await testCommands(by).shouldSucceed(then);
        await asAnna.shouldSucceed(`chmod 0700 ${opened} && chmod 0600 ${STAGING}/journal/${entry}`);
      };

      for (const [who, by] of [['the owner', anna], ['an administrator', admin]] as const) {
        await t.step(`not by a stranger's, who moved the photo back and away again: ${who} gets it home`, async () => {
          const [photo] = await stagePhotos(vfs, BATCH, who === 'the owner' ? 'cove' : 'bay', 1, owner);
          const filed = `${album}/${photo.slice(BATCH.length + 1)}`;
          const entry = await fileIt(photo);
          await undoneInHers(entry, berta, `test -e ${photo} && mv ${photo} ${filed}`);
          assertEquals([await has(photo), await has(filed), await isUndone(vfs, entry)], [false, true, false]);
          await asAnna.shouldSucceed(`access-set ${album} -b --mode=0777`);
          assertEquals((await undo(entry, by)).failed, []);
          const { mode, gid } = (await vfs.get(ADMIN_ACCESS, photo)).props;
          assertEquals([mode & 0o777, gid], [0o640, owner.gid]);
          assertEquals([await has(photo), await has(filed), await isUndone(vfs, entry)], [true, false, true]);
        });
      }

      await t.step("but by an administrator's: a photo they brought back, and she has filed by hand since, stays", async () => {
        const [photo] = await stagePhotos(vfs, BATCH, 'fjord', 1, owner);
        const filed = `${album}/fjord-0.jpg`;
        const entry = await fileIt(photo);
        assertEquals((await undo(entry, admin)).failed, []);
        // As an undo cut off before it marked the entry leaves it.
        const path = `${STAGING}/journal/${entry}`;
        const { undoneAt: _, ...open } = (await vfs.get<{ stagingJournal: Record<string, unknown> }>(ADMIN_ACCESS, path)).attrs.stagingJournal;
        await vfs.update(ADMIN_ACCESS, path, { attrs: { stagingJournal: open } });
        await asAnna.shouldSucceed(`mv ${photo} ${filed}`);
        assertEquals((await undo(entry)).failed.map(({ files }) => files), [[filed]]);
        assertEquals([await has(photo), await has(filed)], [false, true]);
      });

      await t.step('a photo she moved home by hand and closed there stays closed, though the album was closed once too', async () => {
        const [photo] = await stagePhotos(vfs, BATCH, 'loch', 1, owner);
        const entry = await fileIt(photo);
        await asAnna.shouldSucceed(`access-set ${album} -b --mode=0700 --no-recursive && access-set ${album} -b --mode=0777 --no-recursive`);
        await asAnna.shouldSucceed(`mv ${album}/loch-0.jpg ${photo} && access-set ${photo} -b --mode=0700`);
        assertEquals((await undo(entry)).failed.map(({ files }) => files), [[`${photo} (sharing)`]]);
        assertEquals((await vfs.get(ADMIN_ACCESS, photo)).props.mode & 0o777, 0o700);
      });

      await t.step("a stranger's that was cut off, or went as far as their rights do, is finished", async () => {
        await asAnna.shouldSucceed(`chmod 0777 ${opened} ${lakes}`);
        const before = await state();
        for (let after = 1;; after++) {
          const entry = await fileIt(after % 2 ? lake.join(' ') : lake[1]);
          await asAnna.shouldSucceed(`chmod 0644 ${STAGING}/journal/${entry}`);
          const writes = await stoppedAfter(vfs, after, () => berta.exec(`USER=anna staging undo ${entry}`));
          assertEquals(await isUndone(vfs, entry), false);
          if (writes >= after) assertEquals(await has(lake[1]), true);
          assertEquals((await undo(entry)).failed, [], `stopped after ${after}`);
          assertEquals(await state(), before, `stopped after ${after}`);
          if (after % 2 === 0 && writes < after) break;
        }
        await asAnna.shouldSucceed(`chmod 0700 ${opened} ${lakes}`);
      });

      await t.step("nor by a stranger's that made a group again and removed it: the group comes back with its photos", async () => {
        const before = await state();
        const entry = (await entryOf(() => anna.exec(`album add --create ${ALBUMS_ROOT}/Lake ${lake.join(' ')}`)))!;
        assertEquals(await has(lakes), false);
        const { id } = await vfs.get(ADMIN_ACCESS, `${STAGING}/journal/${entry}`);
        const [made] = await vfs.audit(ADMIN_ACCESS, { nodeId: id, op: 'create' });
        const theirs = { ...ADMIN_ACCESS, admin: true, uid: 3500, decision: '01HZXY7Z9ABCDEFG8JKMNPQRW8', cause: made.id };
        await vfs.create(theirs, 'album', GROUPS, '2019-06-14', { props: owner });
        await vfs.unlink(theirs, lakes, GROUPS);
        assertEquals((await undo(entry)).failed, []);
        assertEquals((await state()).groups.map(({ name }) => name), before.groups.map(({ name }) => name));
      });
    }),
);
