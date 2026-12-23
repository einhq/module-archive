/**
 * The pace a shared service is asked at: requests apart, a burst and then the steady rate, and the
 * caller somebody waits for ahead of the others. On a clock of its own, so every time is exact.
 */

import { assertEquals } from '@std/assert';
import { Pace } from '@archive/location/pace';

const LIMITS = { intervalMs: 1000, steadyMs: 15_000 };

/** A pace on a clock that moves when told, and its turns as `<who>@<seconds>`. */
const paced = (burst: number) => {
  let now = 0;
  let timers: { at: number; run: () => void }[] = [];
  const pace = new Pace({ ...LIMITS, burst }, {
    now: () => now,
    later: (run, ms) => {
      const timer = { at: now + ms, run };
      timers.push(timer);
      return () => timers = timers.filter((each) => each !== timer);
    },
  });
  const turns: string[] = [];
  const settle = () => new Promise<void>((resolve) => queueMicrotask(() => queueMicrotask(resolve)));
  return {
    pace,
    turns,
    ask: (who: string, urgent = false) => void pace.turn({ urgent }).then(() => turns.push(`${who}@${now / 1000}`)),
    /** Runs every timer due by `seconds`, in order, and stops the clock there. */
    until: async (seconds: number) => {
      await settle();
      for (;;) {
        const due = timers.filter(({ at }) => at <= seconds * 1000).sort((a, b) => a.at - b.at)[0];
        if (!due) break;
        timers = timers.filter((each) => each !== due);
        now = due.at;
        due.run();
        await settle();
      }
      now = seconds * 1000;
    },
    timers: () => timers.length,
  };
};

Deno.test('a burst goes out a second apart, and the rest four a minute', async () => {
  const { pace, turns, ask, until, timers } = paced(3);
  assertEquals(pace.steady, false);
  for (const who of ['a', 'b', 'c', 'd', 'e']) ask(who);
  await until(60);
  // The allowance grows while the burst goes out, so the first steady one is 15 s from its start.
  assertEquals(turns, ['a@0', 'b@1', 'c@2', 'd@15', 'e@30']);
  assertEquals(timers(), 0);
});

Deno.test('the burst comes back while nobody asks, and no further', async () => {
  const { pace, turns, ask, until } = paced(2);
  ask('a');
  ask('b');
  await until(5);
  assertEquals(pace.steady, true);
  await until(1000);
  assertEquals(pace.steady, false);
  for (const who of ['c', 'd', 'e']) ask(who);
  await until(1100);
  assertEquals(turns, ['a@0', 'b@1', 'c@1000', 'd@1001', 'e@1015']);
});

Deno.test('an urgent caller goes ahead of those who wait, a second after the last, and they wait the longer', async () => {
  const { turns, ask, until } = paced(1);
  ask('first');
  ask('picture');
  await until(0.2);
  ask('search', true);
  ask('search again', true);
  await until(100);
  assertEquals(turns, ['first@0', 'search@1', 'search again@2', 'picture@45']);
});

Deno.test('a hold is for everyone, and a release lets everyone go at once', async () => {
  const { pace, turns, ask, until } = paced(5);
  pace.hold(3000);
  ask('held', true);
  await until(4);
  assertEquals(turns, ['held@3']);
  pace.hold(60_000);
  ask('picture');
  ask('search', true);
  await until(5);
  pace.release();
  await until(5);
  assertEquals(turns, ['held@3', 'search@5', 'picture@5']);
});
