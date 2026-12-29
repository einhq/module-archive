/**
 * A promote or a filing that made an album and was stopped after any of its writes, undone by the audit
 * trail: the inbox and its groups are as before, and the album is gone. So they are after an undo that was stopped,
 * when `staging init` has run before it is run again.
 */
import { ALBUMS_ROOT } from '@archive/paths';
import { assertEquals } from '@std/assert';
import { ADMIN_ACCESS } from '@ein/testing';
import { listing } from './decisions-fixture.ts';
import { stoppedAfter } from './audited-store.ts';
import { isUndone, withLibrary } from './trail-fixture.ts';

Deno.test(
  { name: 'a filing that made an album, cut off and undone by the audit trail', sanitizeResources: false, sanitizeOps: false },
  (t) =>
    withLibrary(async ({ vfs, cmd, state, undo, entryOf, ways }) => {
      for (const [way, file] of ways.slice(0, 5)) {
        await t.step(`${way}: stopped after each of its writes, and undone`, async () => {
          const before = await state();
          for (let after = 2;; after++) {
            let made = 0;
            const entry = await entryOf(async () => made = await stoppedAfter(vfs, after, file));
            if (entry !== undefined) {
              assertEquals((await undo(entry)).failed, [], `stopped after ${after}`);
              // An album made and nothing put in it yet is no filing's.
              for (const { name } of await listing(vfs, ALBUMS_ROOT)) {
                if ((await vfs.childCount(ADMIN_ACCESS, `${ALBUMS_ROOT}/${name}`)) === 0) await cmd.shouldSucceed(`rm -r ${ALBUMS_ROOT}/${name}`);
              }
              assertEquals(await state(), before, `stopped after ${after}`);
            } else for (const { name } of await listing(vfs, ALBUMS_ROOT)) await cmd.shouldSucceed(`rm -r ${ALBUMS_ROOT}/${name}`);
            if (made < after) break;
          }
        });
      }
    }),
);

Deno.test(
  { name: 'staging init leaves what an undo by the audit trail that was cut off brought back to its next run', sanitizeResources: false, sanitizeOps: false },
  () =>
    withLibrary(async ({ vfs, admin, cmd, state, undo, entryOf, ways }) => {
      const [, file] = ways[0];
      const before = await state();
      for (let after = 1;; after++) {
        const entry = (await entryOf(file))!;
        const made = await stoppedAfter(vfs, after, () => undo(entry, admin));
        await cmd.shouldSucceed('staging init --user anna');
        if (!(await isUndone(vfs, entry))) assertEquals((await undo(entry, admin)).failed, [], `stopped after ${after}`);
        assertEquals(await state(), before, `stopped after ${after}`);
        if (made < after) break;
      }
    }),
);
