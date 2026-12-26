import type { DuplicateSet } from '@archive/media/api';
import { assertEquals } from '@std/assert';
import { createDuplicateDecisions, type DecisionTask, type DuplicateDecisionState } from '../duplicate-decisions.ts';
import { DUPLICATE_CLASSES, undoCommands } from '../duplicate-sets.ts';

const SCOPE = '/home/anna/staging/files/inbox';
const COPIES = DUPLICATE_CLASSES.exact[0];

const set = (id: string): DuplicateSet => ({
  key: `exact:${id}`,
  kind: 'exact',
  where: 'library',
  keep: id,
  discard: [`${id}-copy`],
  staged: [],
  existing: [],
  reasons: [],
  carries: [],
  reclaimableBytes: 0,
  flags: [],
  bulk: true,
});

/** Decisions over a queue whose tasks run one at a time, as `step` is called with each command's answer. */
const setup = () => {
  const waiting: { id: number; task: DecisionTask<unknown> }[] = [];
  const said: { message: string; undo?: () => void }[] = [];
  const commands: string[] = [];
  let state: DuplicateDecisionState = { bulk: null, hidden: new Set() };
  let ids = 0;
  let answer: unknown;
  const decisions = createDuplicateDecisions({
    scope: SCOPE,
    queue: {
      enqueue: (task) => {
        waiting.push({ id: ++ids, task: task as DecisionTask<unknown> });
        return ids;
      },
      cancel: (id) => {
        const at = waiting.findIndex((each) => each.id === id);
        if (at < 0) return false;
        waiting.splice(at, 1)[0].task.onCancel?.();
        return true;
      },
    },
    exec: <T>(command: string) => {
      commands.push(command);
      return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer as T);
    },
    say: (message, undo) => said.push({ message, undo }),
    changed: () => {},
    update: (next) => state = next,
  });
  const step = async (next: unknown) => {
    answer = next;
    const { task } = waiting.shift()!;
    try {
      const result = await task.run();
      task.onDone(result);
    } catch (error) {
      task.onFail(error as Error);
    }
  };
  return { decisions, step, waiting, said, commands, state: () => state, hidden: () => [...state.hidden] };
};

const resolved = (more: Record<string, unknown> = {}) => ({ resolved: 1, discarded: 1, journal: 'j1', skipped: [], cursor: null, more: false, remaining: 0, ...more });
const UNDONE = { failed: [] };

Deno.test('duplicate decisions: a bulk run goes on without a list on screen, one at a time, and undoes as one', async () => {
  const { decisions, step, waiting, said, commands, state } = setup();
  const close = decisions.open({ kind: 'exact', where: 'library', has: () => false, reload: () => {} });
  decisions.startBulk(COPIES, 30);
  close();
  decisions.startBulk(DUPLICATE_CLASSES.near[0], 5);
  assertEquals(waiting.length, 1);

  await step(resolved({ discarded: 10, more: true, cursor: 'c1', remaining: 20 }));
  assertEquals([state().bulk?.dropped, state().bulk?.remaining, state().bulk?.tab], [10, 20, COPIES]);
  let reloads = 0;
  decisions.open({ kind: 'near', where: 'library', has: () => false, reload: () => reloads++ });
  await step(resolved({ discarded: 20, journal: 'j2' }));
  assertEquals([state().bulk, reloads, said.at(-1)?.message], [null, 1, '30 copies removed']);

  decisions.undoLast();
  await step(UNDONE);
  assertEquals(commands.at(-1), undoCommands(['j1', 'j2'])[0]);
  decisions.undoLast();
  said.find((each) => each.undo)?.undo?.();
  assertEquals(waiting.length, 0);
});

Deno.test('duplicate decisions: Stop ends the run after the call in flight', async () => {
  const { decisions, step, waiting, said, state } = setup();
  decisions.startBulk(COPIES, 30);
  const running = step(resolved({ discarded: 10, more: true, cursor: 'c1', remaining: 20 }));
  decisions.stopBulk();
  assertEquals(state().bulk?.stopping, true);
  await running;
  assertEquals([state().bulk, waiting.length, said.at(-1)?.message], [null, 0, '10 copies removed']);
});

Deno.test('duplicate decisions: Stop before the next call has started ends the run at once', () => {
  const { decisions, waiting, commands, state } = setup();
  decisions.startBulk(COPIES, 30);
  decisions.stopBulk();
  assertEquals([state().bulk, waiting.length, commands.length], [null, 0, 0]);
});

Deno.test('duplicate decisions: a removal undone elsewhere is not undone again', async () => {
  const { decisions, step, commands } = setup();
  decisions.remove(set('a'));
  await step(resolved({ journal: 'j1' }));
  decisions.remove(set('b'));
  await step(resolved({ journal: 'j2' }));
  decisions.undone(['j2']);
  decisions.undoLast();
  await step(UNDONE);
  assertEquals(commands.at(-1), undoCommands(['j1'])[0]);
});

Deno.test('duplicate decisions: a run that fails can undo what it did before', async () => {
  const { decisions, step, said, commands, state } = setup();
  decisions.startBulk(COPIES, 30);
  await step(resolved({ discarded: 10, more: true, cursor: 'c1', remaining: 20 }));
  await step(new Error('no connection'));
  assertEquals([state().bulk, said.at(-1)?.message], [null, 'Stopped: no connection']);
  said.at(-1)?.undo?.();
  await step(UNDONE);
  assertEquals(commands.at(-1), undoCommands(['j1'])[0]);
});

Deno.test('duplicate decisions: a set stays hidden until a read begun after its removal lands', async () => {
  const { decisions, step, hidden } = setup();
  decisions.remove(set('a'));
  const early = decisions.reading();
  await step(resolved());
  early();
  assertEquals(hidden(), ['exact:a']);
  decisions.reading()();
  assertEquals(hidden(), []);
});

Deno.test('duplicate decisions: undoing a removal cancels it, shows its set, or reads the list that lacks it', async () => {
  const { decisions, step, waiting, hidden } = setup();
  let reloads = 0;
  let held = true;
  decisions.open({ kind: 'exact', where: 'library', has: () => held, reload: () => reloads++ });
  decisions.remove(set('a'));
  decisions.undoLast();
  assertEquals([waiting.length, hidden()], [0, []]);

  decisions.remove(set('a'));
  await step(resolved());
  decisions.undoLast();
  assertEquals(hidden(), ['exact:a']);
  await step(UNDONE);
  assertEquals([hidden(), reloads], [[], 0]);

  decisions.remove(set('b'));
  await step(resolved());
  held = false;
  decisions.undoLast();
  await step(UNDONE);
  assertEquals(reloads, 1);
});

Deno.test('duplicate decisions: a set left as it is comes back, with nothing to undo', async () => {
  const { decisions, step, waiting, said, hidden } = setup();
  decisions.remove(set('a'));
  await step(resolved({ resolved: 0, discarded: 0, journal: null, skipped: [{ key: 'exact:a', reason: 'changed' }] }));
  decisions.undoLast();
  assertEquals([hidden(), waiting.length, said.at(-1)?.message], [[], 0, 'Left as it is: changed']);
});
