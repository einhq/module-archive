/**
 * Who speaks when, once a person has said so for some stretches (`spokenTurns`), and the stretches
 * following their voice when the recording is diarized again (`carryOver`).
 */

import { assertEquals } from '@std/assert';
import { carryOver, changeSpeakers, type HeldAssignment, joinedSpans, type Span, spokenTurns, turnAttrs, voiceTurnsOf, withoutSpans } from '@archive/media/speakers';

Deno.test('spans are joined where they touch and cut piece by piece', () => {
  assertEquals(joinedSpans([[5, 6], [1, 2], [2, 3]]), [[1, 3], [5, 6]]);
  assertEquals(withoutSpans([[0, 10], [20, 30]], [[2, 4], [8, 22]]), [[0, 2], [4, 8], [22, 30]]);
  assertEquals(withoutSpans([[0, 10]], [[0, 10]]), []);
});

Deno.test('a stretch a person decided is cut from every heard voice and given to theirs', () => {
  const voices = [{ heard: [[0, 10]] as Span[], set: [] }, { heard: [[10, 20]] as Span[], set: [[2, 5]] as Span[] }];
  assertEquals(spokenTurns(voices, [[12, 14]]), [[[0, 2], [5, 10]], [[2, 5], [10, 12], [14, 20]]]);
});

Deno.test('a voice left with the ends of cut turns does not speak; a short turn nobody touched does', () => {
  assertEquals(spokenTurns([{ heard: [[9.8, 12.3]], set: [] }, { heard: [], set: [[10, 12]] }], []), [[], [[10, 12]]]);
  assertEquals(spokenTurns([{ heard: [[9.8, 12.3], [20, 20.4]], set: [] }], [[10, 12]]), [[[9.8, 10], [12, 12.3], [20, 20.4]]]);
});

Deno.test('what was heard is kept apart while a person changes it, and dropped when it is the same again', () => {
  const heard: Span[] = [[0, 10]];
  const changed = turnAttrs({ heard, set: [[12, 14.5]] }, [[0, 10], [12, 14.5]]);
  assertEquals(changed, { turns: [[0, 10], [12, 14.5]], talkSeconds: 12.5, turnCount: 2, heardTurns: heard, setTurns: [[12, 14.5]] });
  assertEquals(voiceTurnsOf(changed), { heard, set: [[12, 14.5]] });
  assertEquals(turnAttrs({ heard, set: [] }, heard), { turns: heard, talkSeconds: 10, turnCount: 1, heardTurns: null, setTurns: null });
});

Deno.test('the stretches given to two voices of one person heard as one are both its own', () => {
  const held = (turns: Span[], setTurns: Span[]): HeldAssignment => ({
    turns,
    setTurns,
    detectedBy: 'old',
    detectedAt: null,
    capacity: 4,
    personId: 'p-anna',
    personSource: 'manual',
    personConfidence: null,
    personAssignedAt: null,
    assignLocked: false,
  });
  // The third was made by hand: nothing was heard of it, so no new voice is it.
  const { onto, kept } = carryOver([held([[0, 10]], [[30, 31]]), held([[10, 12]], [[40, 41]]), held([], [[5, 6]])], [
    { id: 'speaker_0', turns: [[0, 12]], talkSeconds: 12, vector: [1] },
  ]);
  assertEquals(onto.get('speaker_0')?.setTurns, [[30, 31], [40, 41]]);
  assertEquals(kept.map((assignment) => assignment.setTurns), [[[5, 6]]]);
});

Deno.test('changes to one recording wait for each other, one that fails included', async () => {
  const order: string[] = [];
  const first = changeSpeakers('/a', async () => {
    await new Promise((resolve) => setTimeout(resolve, 5));
    order.push('first');
    throw new Error('no');
  }).catch(() => order.push('failed'));
  const second = changeSpeakers('/a', () => Promise.resolve(void order.push('second')));
  await Promise.all([first, second]);
  assertEquals(order.filter((step) => step !== 'failed'), ['first', 'second']);
});
