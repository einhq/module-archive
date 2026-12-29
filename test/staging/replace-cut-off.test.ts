/**
 * `staging replace` stopped after any of its writes, as when the server dies, and undone; and its undo stopped after any of its
 * own, and run again by her or by an administrator. All is then as it was, the photo in its album with everything that led to it.
 */
import type { StagingReplaceResult } from '@archive/staging/api';
import { assertEquals } from '@std/assert';
import { stoppedAfter } from './audited-store.ts';
import { type Shelf, SMALL, STAGED, withShelf } from './replace-fixture.ts';
import { isUndone } from './trail-fixture.ts';

const replaced = ({ anna }: Shelf) => anna.execJson<StagingReplaceResult>(`staging replace ${SMALL} ${STAGED}`);

Deno.test({ name: 'a replacement stopped after each of its writes, and undone', sanitizeResources: false, sanitizeOps: false }, () =>
  withShelf(async (shelf) => {
    const { vfs, world, undo, entryOf } = shelf;
    const before = await world();
    for (let after = 1;; after++) {
      let made = 0;
      const entry = await entryOf(async () => made = await stoppedAfter(vfs, after, () => replaced(shelf)));
      if (entry !== undefined && !(await isUndone(vfs, entry))) assertEquals((await undo(entry)).failed, [], `stopped after ${after}`);
      assertEquals(await world(), before, `stopped after ${after}`);
      if (made < after) break;
    }
  }));

for (const who of ['her', 'an administrator'] as const) {
  Deno.test(
    { name: `an undo of a replacement by ${who} stopped after each of its writes, and run again`, sanitizeResources: false, sanitizeOps: false },
    () =>
      withShelf(async (shelf) => {
        const { vfs, admin, anna, world, undo } = shelf;
        const by = who === 'her' ? anna : admin;
        const before = await world();
        for (let after = 1;; after++) {
          const entry = (await replaced(shelf)).journal!;
          const made = await stoppedAfter(vfs, after, () => undo(entry, by));
          if (!(await isUndone(vfs, entry))) assertEquals((await undo(entry, by)).failed, [], `stopped after ${after}`);
          assertEquals(await world(), before, `stopped after ${after}`);
          if (made < after) break;
        }
      }),
  );
}
