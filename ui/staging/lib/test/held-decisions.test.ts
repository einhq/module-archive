import { assertEquals } from '@std/assert';
import type { DecisionPlan } from '../duplicate-decisions.ts';
import { holdDecisions } from '../held-decisions.ts';
import { commandQueue } from './queue-fixture.ts';

type Shown = { message: string; progress: number; action?: { label: string; onClick: () => void } | null };

/** Held decisions, and the progress message on screen. */
const setup = () => {
  const queue = commandQueue();
  const said: string[] = [];
  let shown: Shown | null = null;
  const held = holdDecisions({
    ...queue.host,
    say: (message) => said.push(message),
    changed: () => {},
    progress: (first) => {
      shown = first;
      return { update: (change) => shown = { ...shown!, ...change }, dismiss: () => shown = null };
    },
  });
  return { ...queue, held, said, shown: () => shown as Shown | null };
};

const removal: DecisionPlan = { id: 'a', kind: 'exact', doing: 'Removing 40', done: (files) => `${files} copies removed`, calls: ['one', 'two', 'three'], files: 40 };
const dropped = (discarded: number, journal: string) => ({ discarded, journal, skipped: [] });

Deno.test('held decisions: what runs is followed by a message while its tab is not open, and is the tab’s again on return', async () => {
  const { held, step, said, shown } = setup();
  let told = 0;
  const leaveList = held.subscribe(() => told++);
  const leave = held.decisions.open('exact');
  held.decisions.decide(removal);
  assertEquals([shown(), held.state().decisions.get('a')?.text], [null, 'Removing 40']);

  leave();
  assertEquals([shown()?.message, shown()?.progress, shown()?.action?.label], ['Removing copies: 0 of 40', 0, 'Stop']);
  await step(dropped(10, 'j1'));
  assertEquals([shown()?.message, shown()?.progress], ['Removing copies: 10 of 40', 0.25]);

  const leaveAgain = held.decisions.open('exact');
  assertEquals([shown(), held.state().decisions.get('a')?.text], [null, 'Removing 40: 10 so far']);
  leaveAgain();
  await step(dropped(10, 'j2'));
  await step(dropped(20, 'j3'));
  assertEquals([shown(), said], [null, ['40 copies removed']]);
  assertEquals(told > 0, true);
  leaveList();
  const before = told;
  held.decisions.open('exact');
  assertEquals(told, before, 'one that left is told no more');
});

Deno.test('held decisions: Stop in the message ends it after the call in flight, and cancels what waits', async () => {
  const { held, step, said, shown, waiting } = setup();
  held.decisions.decide(removal);
  held.decisions.decide({ ...removal, id: 'b' });
  const running = step(dropped(10, 'j1'));
  shown()?.action?.onClick();
  assertEquals([shown()?.message, shown()?.action, waiting()], ['Removing copies: 0 of 40, stopping…', null, 0]);
  await running;
  assertEquals([shown(), said], [null, ['10 copies removed, then stopped']]);
});
