import { assertEquals } from '@std/assert';
import type { RunMessage } from '../bulk-run.ts';
import { undoEntries } from '../decision-commands.ts';
import type { DecisionTask } from '../duplicate-decisions.ts';
import { createGroupDecisions, type Decision } from '../group-decisions.ts';
import type { Chunk, GroupRef } from '../selection-command.ts';

const ALBUMS = '/home/anna/staging/albums/inbox';
const group = (name: string): GroupRef => ({ name, path: `${ALBUMS}/${name}`, title: name, memberCount: 10, staging: { memberKey: `k-${name}` } });
const [A, B, C] = ['a', 'b', 'c'].map(group);

type Answer = { journal?: string; changed?: string[] };
const filing = (row: GroupRef, more: Partial<Decision<Answer>> = {}): Decision<Answer> => ({
  row,
  whole: true,
  command: `file ${row.name}`,
  label: `Filing ${row.name}`,
  failed: `Couldn't file ${row.name}`,
  done: () => `${row.name} filed`,
  journal: (answer) => answer.journal ? [answer.journal] : [],
  ...more,
});
const chunk = (row: GroupRef): Chunk => ({ command: `file ${row.name}`, groups: [row], touched: [], decides: 1, files: 10 });
const run = (...rows: GroupRef[]) => ({
  verb: 'Filing',
  label: `Filing ${rows.length} groups`,
  chunks: rows.map(chunk),
  total: { groups: rows.length, files: rows.length * 10 },
  done: (tally: { groups: number }) => `${tally.groups} filed`,
});

/** Decisions over a queue whose first task runs as `step` is called, answered with an answer or an error. */
const setup = () => {
  const waiting: { id: number; task: Partial<DecisionTask<unknown>> & Pick<DecisionTask<unknown>, 'run'> }[] = [];
  const commands: string[] = [];
  const said: { message: string; undo?: () => void }[] = [];
  const last: { message: string; action?: { label: string; onClick: () => void } | null }[] = [];
  let running = 0;
  let ids = 0;
  let answer: unknown;
  const decisions = createGroupDecisions({
    albumsPath: ALBUMS,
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
      dismiss: () => {},
      backlog: () => waiting.length + running,
    },
    exec: <T>(command: string) => {
      commands.push(command);
      return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer as T);
    },
    progress: (): RunMessage => ({ update: () => {}, finish: (message) => last.push(message) }),
    say: (message, undo) => said.push({ message, undo }),
    forget: () => {},
    changed: () => {},
  });
  const step = async (next: unknown) => {
    answer = next;
    const { task } = waiting.shift()!;
    running++;
    try {
      const result = await task.run();
      running--;
      task.onDone?.(result);
    } catch (error) {
      running--;
      task.onFail?.(error as Error);
    }
  };
  /** Put a stream on screen; `calls` is what it was asked. */
  const stream = () => {
    const calls: string[] = [];
    const leave = decisions.open({
      remove: (names) => calls.push(`remove ${names.join(' ')}`),
      reread: (paths) => calls.push(`reread ${paths.map((path) => path.slice(ALBUMS.length + 1)).join(' ')}`),
      moveTo: (name) => calls.push(`moveTo ${name}`),
      announce: () => {},
    });
    return { calls, leave };
  };
  const pending = () => [...decisions.state().pending];
  return { decisions, step, stream, waiting, commands, said, last, pending };
};

Deno.test('group decisions: a run goes on as its stream leaves, and the next stream has its waiting groups pending', async () => {
  const { decisions, step, stream, pending, commands, last } = setup();
  decisions.visit();
  const first = stream();
  decisions.run(run(A, B, C));
  assertEquals(pending(), ['a', 'b', 'c']);

  first.leave();
  await step({ journal: 'j1' });
  assertEquals([pending(), first.calls], [['b', 'c'], []]);

  const second = stream();
  await step({ journal: 'j2' });
  assertEquals([pending(), second.calls], [['c'], ['remove b']]);

  decisions.undoLast();
  assertEquals([pending(), second.calls.at(-1)], [[], 'remove b']);
  await step({ failed: [] });
  assertEquals([commands.at(-1), second.calls.at(-1)], [undoEntries(['j2', 'j1']), 'reread a b']);
  assertEquals(last.length, 2);
});

/** What a command that exits non-zero fails with, as the kit's `ExecError`: its answer so far in `output`. */
const failedWith = (answer: unknown) => Object.assign(new Error('a.jpg: not moved'), { output: JSON.stringify(answer) });

Deno.test('group decisions: an album whose photos did not all move still gets the rest of its setup', async () => {
  const { decisions, step } = setup();
  const made: unknown[] = [];
  const after = (answer: unknown) => {
    made.push(answer);
    return Promise.resolve(true);
  };
  const partial = { album: { path: '/archive/albums/A' } };
  decisions.decide({ ...filing(A), after });
  await step(failedWith(partial));
  assertEquals([made, decisions.state().failures.get('a')?.message.includes('not moved')], [[partial], true]);

  // A failure that made nothing has nothing to set up.
  decisions.decide({ ...filing(B), after });
  await step(new Error('refused'));
  assertEquals([made.length, decisions.state().failures.has('b')], [1, true]);

  let album: unknown;
  let finished: unknown;
  decisions.run({
    ...run(C),
    answered: (answer) => album = answer,
    last: () => {
      finished = album;
      return Promise.resolve(true);
    },
  });
  await step(failedWith(partial));
  await step(true);
  assertEquals(finished, partial);
});

Deno.test('group decisions: the calls that follow the first one are made once', async () => {
  const { decisions, step, commands, waiting } = setup();
  let album: string | undefined;
  decisions.run({
    ...run(A),
    answered: (answer) => album ??= (answer as { album: string }).album,
    then: () => [chunk(B), chunk(C)].map((each) => ({ ...each, command: `${each.command} into ${album}` })),
  });
  for (let i = 0; i < 3; i++) await step({ album: '/archive/albums/A' });
  assertEquals(commands, ['file a', 'file b into /archive/albums/A', 'file c into /archive/albums/A']);
  assertEquals(waiting.length, 0);
});

Deno.test('group decisions: Z cancels a single decision still waiting when the stream is back', async () => {
  const { decisions, step, stream, pending, waiting } = setup();
  decisions.visit();
  const first = stream();
  decisions.decide(filing(A));
  decisions.decide(filing(B));
  first.leave();
  decisions.visit();
  const second = stream();
  assertEquals(pending(), ['a', 'b']);
  decisions.undoLast();
  assertEquals([pending(), waiting.length, second.calls], [['a'], 1, ['moveTo b']]);
  await step({ journal: 'j1' });
  assertEquals([pending(), second.calls.at(-1)], [[], 'remove a']);
});

Deno.test('group decisions: a stream left last does not take the next one away', async () => {
  const { decisions, step, stream } = setup();
  const first = stream();
  const second = stream();
  first.leave();
  decisions.decide(filing(A));
  await step({ journal: 'j1' });
  assertEquals(second.calls, ['remove a']);
});

Deno.test('group decisions: a failure away from the stream is said, and is on its group with Retry on return', async () => {
  const { decisions, step, stream, pending, said, waiting } = setup();
  stream().leave();
  decisions.decide(filing(A));
  await step(new Error('no connection'));
  assertEquals([pending(), said.map((each) => each.message)], [[], ["Couldn't file a: no connection"]]);

  stream();
  const failure = decisions.state().failures.get('a');
  assertEquals(failure?.message, "Couldn't file a: no connection");
  failure?.again(decisions.decide);
  assertEquals([waiting.length, pending(), decisions.state().failures.size], [1, ['a'], 0]);
  await step(new Error('no connection'));
  assertEquals([decisions.state().failures.size, said.length], [1, 1]);
});

Deno.test('group decisions: Z is for this visit, the message for its own decision', async () => {
  const { decisions, step, waiting, said, commands } = setup();
  decisions.visit();
  decisions.decide(filing(A));
  await step({ journal: 'j1' });
  const { undo } = said.at(-1)!;

  decisions.visit();
  decisions.undoLast();
  assertEquals([waiting.length, said.at(-1)?.message], [0, 'Nothing to undo from this visit; the Done tab lists every decision.']);
  undo?.();
  undo?.();
  assertEquals(waiting.length, 1);
  await step({ failed: [] });
  assertEquals(commands.at(-1), undoEntries(['j1']));
});

Deno.test('group decisions: what the Done tab undid is not undone again', async () => {
  const { decisions, step, waiting, commands } = setup();
  decisions.visit();
  decisions.decide(filing(A));
  await step({ journal: 'j1' });
  decisions.run(run(B, C));
  await step({ journal: 'j2' });
  await step({ journal: 'j3' });

  decisions.undone(['j3']);
  decisions.undoLast();
  await step({ failed: [] });
  assertEquals(commands.at(-1), undoEntries(['j2']));
  decisions.undone(['j1']);
  decisions.undoLast();
  assertEquals(waiting.length, 0);
});

Deno.test('group decisions: groups a call of a run leaves as they were come back', async () => {
  const { decisions, step, stream, pending } = setup();
  const { calls } = stream();
  decisions.run(run(A, B));
  await step({ changed: [A.path] });
  assertEquals([pending(), calls], [['b'], ['remove ', 'reread a']]);
  await step(new Error('no connection'));
  assertEquals([pending(), calls.at(-1)], [[], 'reread b']);
});
