import { assertEquals } from '@std/assert';
import type { DecisionTask } from '../duplicate-decisions.ts';
import { DUPLICATE_CLASSES, undoCommands } from '../duplicate-sets.ts';
import { holdDecisions } from '../held-decisions.ts';

const COPIES = DUPLICATE_CLASSES.exact[0];
const LINE = `Removing ${COPIES.bulk}`;

type Shown = { message: string; progress: number; action?: { label: string; onClick: () => void } | null };

/** Held decisions over a queue whose first task runs as `step` is called, and the progress message on screen. */
const setup = () => {
  const waiting: { id: number; task: DecisionTask<unknown> }[] = [];
  const commands: string[] = [];
  const said: { message: string; undo?: () => void }[] = [];
  let running = 0;
  let ids = 0;
  let answer: unknown;
  let shown: Shown | null = null;
  let changes = 0;
  const held = holdDecisions({
    scope: '/home/anna/staging/files/inbox',
    queue: {
      enqueue: (task) => {
        waiting.push({ id: ++ids, task: task as DecisionTask<unknown> });
        return ids;
      },
      cancel: (id) => {
        const at = waiting.findIndex((each) => each.id === id);
        if (at < 0) return false;
        waiting.splice(at, 1);
        return true;
      },
      backlog: () => waiting.length + running,
    },
    exec: <T>(command: string) => {
      commands.push(command);
      return Promise.resolve(answer as T);
    },
    say: (message, undo) => said.push({ message, undo }),
    changed: () => changes++,
    progress: (first) => {
      shown = first;
      return { update: (change) => shown = { ...shown!, ...change }, dismiss: () => shown = null };
    },
  });
  const step = async (next: unknown) => {
    answer = next;
    const { task } = waiting.shift()!;
    running++;
    const result = await task.run();
    running--;
    task.onDone(result);
  };
  return { held, step, waiting, commands, said, shown: () => shown as Shown | null, changes: () => changes };
};

const part = (more: Record<string, unknown> = {}) => ({ resolved: 1, discarded: 10, journal: 'j1', skipped: [], cursor: 'c1', more: true, remaining: 20, ...more });

Deno.test('held decisions: a run whose page is left is followed by a message, and by the page again on return', async () => {
  const { held, step, waiting, said, shown, changes } = setup();
  const leave = held.visit();
  held.decisions.startBulk(COPIES, 30);
  assertEquals(shown(), null);

  leave();
  assertEquals([shown()?.message, shown()?.action?.label], [`${LINE}: 0 so far, 30 left`, 'Stop']);
  await step(part());
  assertEquals([shown()?.message, shown()?.progress], [`${LINE}: 10 so far, 20 left`, 0.33]);

  const leaveAgain = held.visit();
  assertEquals([shown(), held.state().bulk?.dropped], [null, 10]);
  held.decisions.startBulk(COPIES, 20);
  assertEquals(waiting.length, 1);

  leaveAgain();
  await step(part({ discarded: 20, journal: 'j2', more: false, remaining: 0 }));
  assertEquals([shown(), held.state().bulk, said.at(-1)?.message, changes()], [null, null, '30 copies removed', 1]);
});

Deno.test('held decisions: Stop in the message ends the run after the call in flight', async () => {
  const { held, step, said, shown } = setup();
  held.visit()();
  held.decisions.startBulk(COPIES, 30);
  const running = step(part());
  shown()?.action?.onClick();
  assertEquals([shown()?.message, shown()?.action], [`${LINE}: 0 so far, 30 left · stopping…`, null]);
  await running;
  assertEquals([shown(), said.at(-1)?.message], [null, '10 copies removed']);
});

Deno.test('held decisions: the page left last says nothing once the next one is there', () => {
  const { held, shown } = setup();
  const leave = held.visit();
  held.decisions.startBulk(COPIES, 30);
  held.visit();
  leave();
  assertEquals(shown(), null);
});

Deno.test('held decisions: Z undoes a run come back to, and nothing of a visit that was over', async () => {
  const { held, step, waiting, commands, said } = setup();
  held.visit()();
  held.decisions.startBulk(COPIES, 10);
  held.visit();
  await step(part({ more: false, remaining: 0 }));

  held.visit();
  held.decisions.undoLast();
  assertEquals(waiting.length, 0);
  said.at(-1)?.undo?.();
  await step({ failed: [] });
  assertEquals(commands.at(-1), undoCommands(['j1'])[0]);

  held.decisions.startBulk(COPIES, 10);
  held.visit();
  await step(part({ journal: 'j3', more: false, remaining: 0 }));
  held.decisions.undoLast();
  await step({ failed: [] });
  assertEquals(commands.at(-1), undoCommands(['j3'])[0]);
});
