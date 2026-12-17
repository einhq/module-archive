/**
 * Who says the subtitle editor's lines, as set by hand: read from a recording's voices, changed
 * in the draft, and written as `file-set-speaker` takes it.
 *
 * Pure, so it is tested without a browser.
 */

import type { MediaSpeaker } from '@archive/media/api';
import { type Span, withoutSpans } from '@archive/media/speakers';
import type { DraftCue } from './subtitle-edit.ts';
import { overlapSeconds, speakerLabel } from './vtt.ts';

/** Who a person said speaks a line: a voice of the recording, someone else, someone new, or nobody to be named. */
export type LineSpeaker =
  | { kind: 'voice'; speakerPath: string }
  | { kind: 'person'; path: string; name: string }
  | { kind: 'new'; name: string }
  | { kind: 'none' };

/** A voice's number, from its name in the file or its node's. */
const numberOf = (name: string): number => Number(/(\d+)$/.exec(name)?.[1] ?? -1);

/** How `file-set-speaker` names who says a line. */
const whoArgument = (said: LineSpeaker): string => {
  switch (said.kind) {
    case 'voice':
      return said.speakerPath.slice(said.speakerPath.lastIndexOf('/') + 1);
    case 'person':
      return said.path;
    case 'new':
      return `new:${said.name}`;
    case 'none':
      return 'none';
  }
};

/**
 * The lines with who a person said speaks each, where that covers most of the line; the others are
 * left to what was heard.
 */
export const withSetSpeakers = (cues: DraftCue[], speakers: MediaSpeaker[], cleared: Span[]): DraftCue[] => {
  const answers: { said: LineSpeaker; turns: Span[] }[] = [
    ...speakers.flatMap((speaker) => speaker.setTurns ? [{ said: { kind: 'voice' as const, speakerPath: speaker.speakerPath }, turns: speaker.setTurns }] : []),
    ...(cleared.length > 0 ? [{ said: { kind: 'none' as const }, turns: cleared }] : []),
  ];
  return cues.map((cue) => {
    const answer = answers.find(({ turns }) => overlapSeconds(cue, turns) > (cue.end - cue.start) / 2);
    return answer ? { ...cue, said: answer.said } : cue;
  });
};

/**
 * Someone the draft names who is no voice of the recording yet, as the voice they become when it
 * is saved: the next numbers, so each has a colour of their own.
 */
export const draftSpeakers = (cues: DraftCue[], speakers: MediaSpeaker[]): MediaSpeaker[] => {
  const added = new Map<string, MediaSpeaker>();
  let number = Math.max(-1, ...speakers.map((speaker) => numberOf(speaker.speaker)));
  for (const { said } of cues) {
    if (said?.kind !== 'person' && said?.kind !== 'new') continue;
    const key = whoArgument(said);
    if (!added.has(key)) added.set(key, { speakerPath: key, speaker: `speaker_${++number}`, turns: [], talkSeconds: 0, personName: said.name });
  }
  return [...added.values()];
};

/** The voice behind an answer, of the recording's or the draft's (`draftSpeakers`); undefined for nobody. */
export const speakerOfAnswer = (said: LineSpeaker, speakers: MediaSpeaker[]): MediaSpeaker | undefined => {
  if (said.kind === 'none') return undefined;
  const path = said.kind === 'voice' ? said.speakerPath : whoArgument(said);
  return speakers.find((speaker) => speaker.speakerPath === path);
};

/** One choice for who says a line. */
export type SpeakerChoice = { said: LineSpeaker; label: string; speaker?: MediaSpeaker; group: 'voices' | 'people' | 'new' };

/** How many people are listed at once; typing narrows them. */
const PEOPLE_LISTED = 30;

/**
 * Who a line can be given to, narrowed by what is typed: the recording's voices and those the draft
 * adds, then everyone named who is not among them, then someone new by the name typed, unless it is
 * someone's already.
 */
export const speakerChoices = (
  typed: string,
  voices: MediaSpeaker[],
  added: MediaSpeaker[],
  people: { path: string; label: string; name: string }[],
  matches: (texts: string[], typed: string) => boolean,
): SpeakerChoice[] => {
  const present = new Set([...voices.map((voice) => voice.personPath), ...added.map((voice) => voice.speakerPath)]);
  const inRecording = [
    ...voices.map((speaker): SpeakerChoice => ({ said: { kind: 'voice', speakerPath: speaker.speakerPath }, label: speakerLabel(speaker), speaker, group: 'voices' })),
    ...added.map((speaker): SpeakerChoice => {
      const name = speaker.personName!;
      const said: LineSpeaker = speaker.speakerPath.startsWith('new:') ? { kind: 'new', name } : { kind: 'person', path: speaker.speakerPath, name };
      return { said, label: name, speaker, group: 'voices' };
    }),
  ].filter((choice) => matches([choice.label], typed));
  const others = people.filter((person) => !present.has(person.path) && matches([person.label], typed)).slice(0, PEOPLE_LISTED)
    .map((person): SpeakerChoice => ({ said: { kind: 'person', path: person.path, name: person.name }, label: person.label, group: 'people' }));
  const name = typed.replace(/\s+/g, ' ').trim();
  const known = [...inRecording.map((choice) => choice.label), ...people.map((person) => person.name)].some((label) => label.toLowerCase() === name.toLowerCase());
  return [...inRecording, ...others, ...(/\p{L}/u.test(name) && !known ? [{ said: { kind: 'new' as const, name }, label: name, group: 'new' as const }] : [])];
};

/** Seconds as `file-set-speaker` takes them, to the millisecond a transcript keeps. */
const seconds = (value: number): string => String(Math.round(value * 1000) / 1000);

/**
 * What to tell `file-set-speaker` for `before`, the lines as they were read, to become `after`:
 * every line set anew or set at other times, and `auto` for the time no line is set in any more.
 * Empty lines are left out, as they are from the transcript.
 */
export const speakerArguments = (before: DraftCue[], after: DraftCue[]): string[] => {
  const argumentOf = (cue: DraftCue): string => `${seconds(cue.start)}-${seconds(cue.end)}=${whoArgument(cue.said!)}`;
  const was = before.filter((cue) => cue.said);
  const is = after.filter((cue) => cue.said && cue.text.trim() && cue.end > cue.start);
  const known = new Set(was.map(argumentOf));
  const released = withoutSpans(was.map((cue): Span => [cue.start, cue.end]), is.map((cue): Span => [cue.start, cue.end]));
  return [
    ...is.map(argumentOf).filter((argument) => !known.has(argument)),
    ...released.filter(([start, end]) => seconds(start) !== seconds(end)).map(([start, end]) => `${seconds(start)}-${seconds(end)}=auto`),
  ];
};

/** What the subtitle editor saves: the lines as WebVTT when they changed, and who says them as `file-set-speaker` takes it. */
export type TranscriptEdit = { vtt?: string; speakers: string[] };
