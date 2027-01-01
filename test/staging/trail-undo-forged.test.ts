/**
 * An administrator undoes a filing with their own authority, so goes only by what the area's owner or an administrator decided,
 * and of that only by their own writes. Whoever may write in her journal can make an entry in it, with true records of what
 * they did under its decision.
 */
import { ALBUMS_ROOT } from '@archive/paths';
import type { StagingDiscardResult } from '@archive/staging/api';
import { assertEquals, assertStringIncludes } from '@std/assert';
import { ADMIN_ACCESS, testCommands } from '@ein/testing';
import { stagePhotos } from './decisions-fixture.ts';
import { BATCH, isUndone, STAGING, withLibrary } from './trail-fixture.ts';

Deno.test(
  { name: "whose decision an administrator's undo of a filing goes by", sanitizeResources: false, sanitizeOps: false },
  (t) =>
    withLibrary(async ({ vfs, admin, anna, signIn, cmd, asAnna, owner, lake, lakes, state, undo, entryOf }) => {
      await cmd.shouldSucceed('user-create berta --uid 3500 && user-passwd berta --new-password secret2');
      const berta = await signIn('berta', 'secret2');
      const open = `${ALBUMS_ROOT}/Open`;
      await cmd.shouldSucceed(`mkdir -p ${open} && chmod 0777 ${open}`);
      const opened = `/home/anna ${STAGING} ${STAGING}/journal ${STAGING}/files ${STAGING}/files/inbox ${BATCH}`;
      const bertasOwn = '/home/berta/staging/files/inbox/own';
      await testCommands(berta).shouldSucceed(`staging init && mkdir -p ${bertasOwn}`);
      const has = (path: string) => vfs.exists(ADMIN_ACCESS, path);

      /** An entry berta makes in anna's journal while that is open, of a photo of hers she moves out of anna's inbox. Both folders are closed to her after. */
      const forge = async (name: string) => {
        await asAnna.shouldSucceed(`chmod 0777 ${opened}`);
        await cmd.shouldSucceed(`chmod 0777 ${open}`);
        const [bait] = await stagePhotos(vfs, bertasOwn, `bait-${name}`, 1, { uid: 3500, gid: owner.gid });
        const [from] = await stagePhotos(vfs, BATCH, name, 1, { uid: 3500, gid: owner.gid });
        const to = `${open}/${name}-0.jpg`;
        const forged = `01HZXY7Z9ABCDEFG8JKMNPQR${name === 'evil' ? 'W8' : 'W9'}`;
        const attrs = JSON.stringify({ inbox: 'anna', category: 'inbox', action: 'file', files: 1, summary: 'forged', at: new Date().toISOString(), state: 'done' });
        const steps = [`mknode -t file --as x=1 ${STAGING}/journal/${forged}`, `attrs -J 'stagingJournal=${attrs}' ${STAGING}/journal/${forged}`, `mv ${from} ${to}`];
        // An undo makes no entry of its own, which would be a file its decision made.
        const { journal } = await berta.execJson<StagingDiscardResult>(`staging discard ${bait}`);
        await berta.exec(`trash() { ${steps.join('; ')}; }; staging undo ${journal}`);
        await berta.exec('unset -f trash');
        await asAnna.shouldSucceed(`chmod 0700 ${opened}`);
        await cmd.shouldSucceed(`chmod 0755 ${open}`);
        assertEquals([await has(from), await has(to), await has(`${STAGING}/journal/${forged}`)], [false, true, true]);
        return { forged, from, to };
      };

      await t.step('not by one someone else forged in her journal', async () => {
        const { forged, from, to } = await forge('evil');
        assertStringIncludes((await admin.exec(`staging undo ${forged} --user anna`)).error ?? '', 'made by neither anna nor an administrator');
        assertEquals([await has(from), await has(to), await isUndone(vfs, forged)], [false, true, false]);
      });

      await t.step('but by one of a member of sudo, who decides as an administrator under their own uid', async () => {
        await cmd.shouldSucceed('group-exists sudo || group-create sudo; group-add-member sudo berta');
        const { forged, from, to } = await forge('good');
        assertEquals((await undo(forged, admin)).failed, []);
        assertEquals([await has(from), await has(to), await isUndone(vfs, forged)], [true, false, true]);
        await cmd.shouldSucceed(`rm ${from}`);

        const before = await state();
        await testCommands(berta).shouldSucceed('user-elevate --password=secret2');
        const { journal } = await berta.execJson<StagingDiscardResult>(`staging discard ${lakes} --user anna`);
        assertEquals([await has(lake[0]), (await undo(journal!, admin)).failed], [false, []]);
        assertEquals(await state(), before);

        // A filing of hers stays an administrator's when she is one no more.
        const promoted = (await entryOf(() => berta.exec(`staging promote ${lakes} --user anna`)))!;
        await cmd.shouldSucceed('group-remove-member sudo berta');
        assertEquals([await has(lake[0]), (await undo(promoted, admin)).failed], [false, []]);
        assertEquals(await state(), before);
      });

      await t.step("nor, undoing one of hers, by what somebody else's writes with its id say", async () => {
        const [theirs] = await stagePhotos(vfs, BATCH, 'theirs', 1, { uid: 3500, gid: owner.gid });
        const before = await state();
        const entry = (await entryOf(() => anna.exec(`staging promote ${lakes}`)))!;
        const { id } = await vfs.get(ADMIN_ACCESS, `${STAGING}/journal/${entry}`);
        const [{ decision }] = await vfs.audit(ADMIN_ACCESS, { nodeId: id, op: 'create' });
        await vfs.rename({ ...ADMIN_ACCESS, uid: 3500, decision }, BATCH, 'theirs-0.jpg', open, 'theirs-0.jpg');
        assertEquals((await undo(entry, admin)).failed, []);
        assertEquals([await has(lake[0]), await has(theirs), await has(`${open}/theirs-0.jpg`)], [true, false, true]);
        assertEquals((await state()).inbox, before.inbox.filter((row) => row.name !== 'theirs-0.jpg'));
      });
    }),
);
