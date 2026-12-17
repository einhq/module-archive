import { assertEquals } from '@std/assert';
import type { MediaSpeaker } from '@archive/media/api';
import { draftSpeakers, speakerArguments, speakerChoices, speakerOfAnswer, withSetSpeakers } from '../line-speakers.ts';
import { draftFrom, joinWithNext, splitCue, startCueAt, updateCue } from '../subtitle-edit.ts';
import { attachSpeakers } from '../vtt.ts';

const matches = (texts: string[], typed: string) => texts.some((text) => text.toLowerCase().includes(typed.toLowerCase()));
const voice = (index: number, turns: [number, number][], more: Partial<MediaSpeaker> = {}): MediaSpeaker => ({
  speakerPath: `/rec/a.mp4/metadata/transcript/speakers/s${index}`,
  speaker: `speaker_${index}`,
  turns,
  talkSeconds: 0,
  ...more,
});
const S0 = voice(0, [[0, 4]]);
const S1 = voice(1, [[4, 8]], { setTurns: [[6, 8]] });
const lines = () =>
  withSetSpeakers(
    draftFrom([{ start: 0, end: 2, text: 'ett' }, { start: 4, end: 6, text: 'två' }, { start: 6.1, end: 8, text: 'tre' }, { start: 9, end: 10, text: 'fyra' }]),
    [S0, S1],
    [[9, 10]],
  );

Deno.test('a line is read as set by hand where that covers most of it', () => {
  assertEquals(lines().map((cue) => cue.said?.kind), [undefined, undefined, 'voice', 'none']);
  assertEquals(speakerArguments(lines(), lines()), []);
});

Deno.test('the time said to be nobody’s leaves a line without a speaker, whoever overlaps it a little', () => {
  const spoken = attachSpeakers([{ start: 9, end: 10.4, text: '' }, { start: 10, end: 12, text: '' }], [voice(0, [[10, 12]])], [[9, 10]]);
  assertEquals(spoken.map((cue) => cue.speaker?.speaker), [undefined, 'speaker_0']);
});

Deno.test('what is saved is the lines set anew, moved or given back', () => {
  const before = lines();
  const [first, , third, fourth] = before;
  assertEquals(speakerArguments(before, updateCue(before, first.id, { said: { kind: 'person', path: '/archive/people/anna', name: 'Anna' } })), [
    '0-2=/archive/people/anna',
  ]);
  assertEquals(speakerArguments(before, updateCue(before, first.id, { said: { kind: 'new', name: 'Bo Exempel' } })), ['0-2=new:Bo Exempel']);
  // Moved, the old time is given back, less what the line still covers.
  assertEquals(speakerArguments(before, startCueAt(before, third.id, 7)), ['7-8=s1', '6.1-7=auto']);
  assertEquals(speakerArguments(before, updateCue(before, fourth.id, { said: undefined })), ['9-10=auto']);
  assertEquals(speakerArguments(before, before.filter((cue) => cue.id !== fourth.id)), ['9-10=auto']);
  assertEquals(speakerArguments(before, updateCue(before, third.id, { text: ' ' })), ['6.1-8=auto']);
});

Deno.test('both halves of a split line keep who says it, and a joined one is said as its first', () => {
  const before = lines();
  const third = before[2];
  const split = splitCue(before, third.id, 1, 7)!.cues;
  assertEquals(split.filter((cue) => cue.said?.kind === 'voice').map((cue) => [cue.start, cue.end]), [[6.1, 7], [7, 8]]);
  assertEquals(joinWithNext(before, third.id)!.at(-1)!.said, third.said);
});

Deno.test('people the draft adds are voices of their own, one each', () => {
  const anna = { kind: 'person' as const, path: '/archive/people/anna', name: 'Anna' };
  const before = lines();
  const draft = updateCue(updateCue(updateCue(before, before[0].id, { said: anna }), before[1].id, { said: { kind: 'new', name: 'Bo' } }), before[3].id, { said: anna });
  const added = draftSpeakers(draft, [S0, S1]);
  assertEquals(added.map((speaker) => [speaker.speaker, speaker.personName]), [['speaker_2', 'Anna'], ['speaker_3', 'Bo']]);
  assertEquals(speakerOfAnswer(anna, [S0, S1, ...added])?.speaker, 'speaker_2');
  assertEquals(speakerOfAnswer({ kind: 'none' }, added), undefined);
});

Deno.test('the choices are the voices, then the people not among them, then someone new by a name nobody has', () => {
  const people = [
    { path: '/archive/people/anna', label: 'Anna (Anna Exempel)', name: 'Anna' },
    { path: '/archive/people/disa', label: 'Disa', name: 'Disa' },
  ];
  const voices = [S0, { ...S1, personPath: '/archive/people/anna', personName: 'Anna' }];
  const labels = (typed: string) => speakerChoices(typed, voices, [], people, matches).map((choice) => [choice.group, choice.label]);
  assertEquals(labels(''), [['voices', 'Speaker 1'], ['voices', 'Anna'], ['people', 'Disa']]);
  assertEquals(labels('anna'), [['voices', 'Anna']]);
  assertEquals(labels('Anna B'), [['new', 'Anna B']]);
  assertEquals(labels('4'), []);
});
