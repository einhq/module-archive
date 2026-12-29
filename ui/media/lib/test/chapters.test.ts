import { assertEquals } from '@std/assert';
import { canStartChapter, movedStart } from '../chapters.ts';

Deno.test('a chapter starts clear of the others, and a moved start never passes a neighbour', () => {
  const starts = [0, 10, 20];
  assertEquals([0.2, 5, 10.3, 29.8].map((t) => canStartChapter(starts, 30, t)), [false, true, false, false]);
  assertEquals(movedStart(starts, 30, 1, 12), 12);
  assertEquals(movedStart(starts, 30, 1, 25), 19.4);
  assertEquals(movedStart(starts, 30, 2, 40), 29.4);
  assertEquals(movedStart(starts, 30, 0, 5), null);
  assertEquals(movedStart(starts, 30, 1, 10), null);
  // Set 0.5 s after its neighbour by the command: earlier is nowhere, not later.
  assertEquals(movedStart([0, 10, 10.5], 30, 2, 10), null);
});
