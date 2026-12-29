/**
 * PG tier: the undo of a filing, a discard or a replacement by the audit trail as PostgreSQL keeps it: some of the ways of
 * filing into an album made for it, a discard, and a library photo replaced, undone whole and stopped half-way and run
 * again. Gated by EIN_TEST_PG.
 */
import { assertEquals } from '@std/assert';
import { pgTest } from '@ein/testing';
import { stoppedAfter } from './audited-store.ts';
import { SMALL, STAGED, withPgShelf } from './replace-fixture.ts';
import { isUndone, withPgLibrary } from './trail-fixture.ts';

pgTest('a filing and a discard are undone by the audit trail in PostgreSQL', (t) =>
  withPgLibrary(async ({ vfs, anna, lakes, folder, state, undo, entryOf, ways }) => {
    const discard = () => anna.execJson(`staging discard ${lakes} ${folder}`);
    for (const [way, file] of [ways[0], ways[4], ways[5], ['a group and a folder discarded', discard] as const]) {
      await t.step(way, async () => {
        const before = await state();
        const entry = (await entryOf(file))!;
        const writes = await stoppedAfter(vfs, Infinity, () => undo(entry));
        assertEquals(await state(), before);
        for (const after of new Set([1, writes >> 1, writes - 2])) {
          const again = (await entryOf(file))!;
          await stoppedAfter(vfs, after, () => undo(again));
          if (!(await isUndone(vfs, again))) assertEquals((await undo(again)).failed, [], `stopped after ${after} of ${writes}`);
          assertEquals(await state(), before, `stopped after ${after} of ${writes}`);
        }
      });
    }
  }));

pgTest('a replacement is undone by the audit trail in PostgreSQL, also one that was cut off', () =>
  withPgShelf(async ({ vfs, anna, world, undo, entryOf }) => {
    const replace = () => anna.execJson(`staging replace ${SMALL} ${STAGED}`);
    const before = await world();
    let made = 0;
    const entry = (await entryOf(async () => made = await stoppedAfter(vfs, Infinity, replace)))!;
    const writes = await stoppedAfter(vfs, Infinity, () => undo(entry));
    assertEquals([await isUndone(vfs, entry), await world()], [true, before]);
    for (const [at, all] of [[made >> 1, made], [made - 2, made]]) {
      const half = await entryOf(() => stoppedAfter(vfs, at, replace));
      if (half !== undefined && !(await isUndone(vfs, half))) assertEquals((await undo(half)).failed, [], `cut off after ${at} of ${all}`);
      assertEquals(await world(), before, `cut off after ${at} of ${all}`);
    }
    for (const after of [1, writes >> 1, writes - 2]) {
      const again = (await entryOf(replace))!;
      await stoppedAfter(vfs, after, () => undo(again));
      if (!(await isUndone(vfs, again))) assertEquals((await undo(again)).failed, [], `undo cut off after ${after} of ${writes}`);
      assertEquals(await world(), before, `undo cut off after ${after} of ${writes}`);
    }
  }));
