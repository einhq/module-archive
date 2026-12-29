import { assertEquals } from '@std/assert';
import { createDuplicateDecisions, type DecisionPlan, type DuplicateDecisionState } from '../duplicate-decisions.ts';
import { undoCommands } from '../duplicate-sets.ts';
import { commandQueue } from './queue-fixture.ts';

/** Decisions over a queue whose calls are answered one at a time by `step`. */
const setup = () => {
  const queue = commandQueue();
  const said: { message: string; undo?: () => void; color?: string }[] = [];
  let state: DuplicateDecisionState = { decisions: new Map(), away: null, reads: 0 };
  let changes = 0;
  const decisions = createDuplicateDecisions({
    ...queue.host,
    say: (message, undo, color) => said.push({ message, undo, color }),
    changed: () => changes++,
    update: (next) => state = next,
  });
  /** What stands in the place of `id`: its text, and `partial` when some of that is still there. */
  const line = (id: string) => {
    const decision = state.decisions.get(id);
    return decision && (decision.partial ? [decision.text, 'partial'] : decision.text);
  };
  return { ...queue, decisions, said, state: () => state, line, changes: () => changes };
};

const plan = (id: string, files = 3, more: Partial<DecisionPlan> = {}): DecisionPlan => ({
  id,
  kind: 'exact',
  doing: `Removing ${files}`,
  done: (dropped) => `${dropped} removed`,
  calls: [`remove ${id}`],
  files,
  ...more,
});
const answer = (discarded: number, journal: string, more: Record<string, unknown> = {}) => ({ discarded, journal, skipped: [], ...more });
const UNDONE = { failed: [] };

Deno.test('a decision stands where what it is about was, says what it does and then what it did, and is undone from there', async () => {
  const { decisions, step, commands, said, line, state, changes } = setup();
  decisions.open('exact');
  decisions.decide(plan('a'));
  assertEquals([line('a'), commands], ['Removing 3', []]);
  await step(answer(3, 'j1'));
  assertEquals([line('a'), said, changes(), state().reads], ['3 removed', [], 1, 0], 'the line says it, so no message does');

  assertEquals(decisions.undoLast(), 'a');
  assertEquals(line('a'), 'Undoing: 3 removed');
  await step(UNDONE);
  assertEquals([commands, line('a'), state().reads], [['remove a', undoCommands(['j1'])[0]], undefined, 1]);
  assertEquals(decisions.undoLast(), undefined);
});

Deno.test('one that takes several calls says how far it has come, and Stop ends it after the call in flight', async () => {
  const { decisions, step, line, state, waiting } = setup();
  decisions.open('exact');
  decisions.decide(plan('a', 30, { calls: ['one', 'two', 'three'] }));
  await step(answer(10, 'j1'));
  assertEquals([line('a'), state().decisions.get('a')?.stoppable], ['Removing 30: 10 so far', true]);
  const second = step(answer(10, 'j2'));
  decisions.stop('a');
  assertEquals([line('a'), waiting()], ['Removing 30: 10 so far, stopping…', 0]);
  await second;
  assertEquals([line('a'), state().reads], [['20 removed, then stopped', 'partial'], 1], 'what is left of it is read again');
});

Deno.test('taken back before it ran it is cancelled, and while it runs it is undone as soon as the call has ended', async () => {
  const { decisions, step, commands, line, waiting } = setup();
  decisions.open('exact');
  decisions.decide(plan('a'));
  decisions.decide(plan('b', 6, { calls: ['one', 'two'] }));
  const first = step(answer(3, 'j1'));
  decisions.undo('b');
  assertEquals([line('b'), waiting()], [undefined, 0]);
  await first;

  decisions.decide(plan('b', 6, { calls: ['one', 'two'] }));
  const running = step(answer(3, 'j2'));
  decisions.undo('b');
  assertEquals(line('b'), 'Removing 6, then undoing it…');
  assertEquals(decisions.undoLast(), 'a', 'the one before it is the last there is to take back');
  await running;
  await step(UNDONE);
  await step(UNDONE);
  assertEquals(commands, ['remove a', 'one', ...undoCommands(['j1']), ...undoCommands(['j2'])]);
});

Deno.test('one that fails says why; what it did before that can be undone, and nothing done leaves nothing', async () => {
  const { decisions, step, said, line, commands } = setup();
  decisions.open('exact');
  decisions.decide(plan('a'));
  await step(new Error('no connection'));
  assertEquals([line('a'), said.at(-1)], [undefined, { message: 'Removing 3 failed: no connection', undo: undefined, color: 'red' }]);

  decisions.decide(plan('b', 6, { calls: ['one', 'two', 'three'] }));
  await step(answer(3, 'j1'));
  await step(new Error('no connection'));
  assertEquals(line('b'), ['3 removed, then it failed: no connection', 'partial']);
  said.at(-1)!.undo!();
  await step(UNDONE);
  assertEquals([line('b'), commands.at(-1)], [undefined, undoCommands(['j1'])[0]]);
});

Deno.test('photos left alone are counted, with why, and stay to decide on', async () => {
  const { decisions, step, said, line, state } = setup();
  decisions.open('exact');
  decisions.decide(plan('a'));
  await step(answer(2, 'j1', { skipped: [{ key: 'exact:1', reason: 'keep-gone' }] }));
  assertEquals(line('a'), ['2 removed. 1 photo was left as it is: the photo it is a copy of is gone or changed', 'partial']);
  decisions.decide(plan('b'));
  await step(answer(0, 'j2', { journal: null, skipped: [{ key: 'exact:2', reason: 'changed' }] }));
  assertEquals([line('b'), said.at(-1)?.message, state().reads], [undefined, 'Nothing removed: it changed in the meantime', 2]);
});

Deno.test('keeping every file drops none and is undone by its own commands; a library photo replaced counts as one that went', async () => {
  const { decisions, step, commands, line, state } = setup();
  decisions.open('near');
  decisions.decide(plan('a', 0, { kind: 'near', doing: 'Keeping both', done: () => 'Both kept', calls: ['separate a'], undo: ['separate a --off'] }));
  await step({ ok: true });
  assertEquals([line('a'), state().decisions.get('a')?.keeps], ['Both kept', true]);
  decisions.undo('a');
  await step({ ok: true });
  assertEquals(commands.at(-1), 'separate a --off');

  decisions.decide(plan('b', 3, { kind: 'near', calls: ['replace b', 'remove b'] }));
  await step({ replaced: '/archive/albums/lake/b.jpg', journal: 'j1' });
  await step(answer(2, 'j2'));
  assertEquals([line('b'), state().decisions.get('b')?.keeps], ['3 removed', false]);
  decisions.undo('b');
  await step(UNDONE);
  assertEquals(commands.at(-1), "staging undo 'j2' 'j1'", 'the newest first');
});

Deno.test('several at once say what they did in one message, with one Undo, once the last is over', async () => {
  const { decisions, step, said, commands } = setup();
  decisions.open('exact');
  decisions.decideAll([plan('a'), plan('b'), plan('c')], (files) => `${files} removed from three folders`);
  await step(answer(3, 'j1'));
  decisions.undo('c');
  assertEquals(said, []);
  await step(answer(3, 'j2'));
  assertEquals(said.map(({ message }) => message), ['6 removed from three folders']);
  said[0].undo!();
  await step(UNDONE);
  await step(UNDONE);
  assertEquals(commands.slice(2), [...undoCommands(['j1']), ...undoCommands(['j2'])]);
});

Deno.test('one that ends while its tab is not open says so with Undo, and so do several, once', async () => {
  const { decisions, step, said, state } = setup();
  const leave = decisions.open('exact');
  decisions.decide(plan('a'));
  decisions.open('near');
  leave();
  assertEquals(state().away, { what: 'copies', dropped: 0, files: 3, stopping: false });
  await step(answer(3, 'j1'));
  assertEquals([said.map(({ message }) => message), state().away], [['3 removed'], null]);
  decisions.decideAll([plan('b'), plan('c')], (files) => `${files} removed in all`);
  await step(answer(3, 'j2'));
  await step(answer(3, 'j3'));
  assertEquals(said.map(({ message }) => message), ['3 removed', '6 removed in all']);

  decisions.open('exact');
  assertEquals(state().decisions.size, 0, 'a list read from its start has them no more');
  said[1].undo!();
  assertEquals(state().decisions.size, 0);
});

Deno.test('one undone elsewhere is not undone again, and what it was about is there again', async () => {
  const { decisions, step, line, waiting } = setup();
  decisions.open('exact');
  decisions.decide(plan('a'));
  await step(answer(3, 'j1'));
  decisions.undone(['j1']);
  assertEquals([line('a'), decisions.undoLast(), waiting()], [undefined, undefined, 0]);
});

Deno.test('an undo that fails can be tried again, and one done in part says what stayed', async () => {
  const { decisions, step, said, line } = setup();
  decisions.open('exact');
  decisions.decide(plan('a'));
  await step(answer(3, 'j1'));
  decisions.undo('a');
  await step(new Error('no connection'));
  assertEquals([line('a'), said.at(-1)?.message], ['3 removed', 'Couldn’t undo: no connection']);
  decisions.undo('a');
  await step({ failed: [{ id: 'j1', reason: 'the trash was emptied', files: [] }] });
  assertEquals([line('a'), said.at(-1)?.message], [undefined, 'Undone in part: the trash was emptied']);
});
