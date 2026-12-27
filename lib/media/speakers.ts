/**
 * The voices of a recording: one node per speaker, under `<file>/metadata/transcript/speakers/`.
 *
 * A speaker is what a person is to a recording — the voice analog of a face region. It holds
 * one voiceprint for all of that voice (EMS pools the turns' voiceprints, weighted by length),
 * the turns it spoke as data (`[[start, end], …]`), how long it spoke, and the person fields
 * every identity tool already speaks: `personId`, `personSource`, `personConfidence`,
 * `assignLocked`. Turns are not nodes: a tape side has a thousand of them and nothing names a
 * turn — what a person names is a voice (ein/core#516).
 *
 * Turns EMS could attribute to no voice stay on the `speakers` directory as `unattributed`, so
 * the timeline of who spoke when is complete without inventing a speaker for them.
 *
 * A person can say who speaks from one second to another, over what the diarizer heard
 * (`file-set-speaker`). The stretch is then in the voice's `setTurns`, or in the directory's
 * `clearedTurns` when nobody is to be named for it, and `turns` is what comes of both: the heard
 * turns outside every such stretch, and the voice's own. Everything reads `turns`; the heard ones
 * are kept apart (`heardTurns`) while they differ, so that taking a stretch back restores them.
 */

import type { VoiceSpeaker } from '@ems/client';

export const SPEAKERS_DIR = 'speakers';
export const VOICE_EMBEDDING_TYPE = 'voice';

/**
 * File-node attr: how the recording's voices were found, as EMS names it (`voices/<n>+<diarizer>+<embedder>`,
 * `generations().voiceprint` in `@ems/client`), written with `speakersAt`. A recording whose voices
 * were found otherwise is diarized again (`media.speakers.stale`).
 */
export const VOICES_BY_ATTR = 'voicesBy';

/**
 * File-node attr, true when the last run found the voices of a recording that had been through one
 * before (`voiceprint-file -f`). Who they are is then decided behind the voices of new recordings.
 */
export const VOICES_AGAIN_ATTR = 'voicesAgain';

/** A turn: seconds into the recording. */
export type Span = [number, number];

/** The attrs of a speaker node. */
export type SpeakerAttrs = {
  embeddingType: typeof VOICE_EMBEDDING_TYPE;
  capacity: number;
  fileId: string;
  detectedAt: string;
  detectedBy: string;
  /** EMS's file-wide label (`speaker_0`, … by first appearance), meaningful within this file only. */
  speaker: string;
  /** When it speaks, in time order: what was heard, with what a person said over it. */
  turns: Span[];
  talkSeconds: number;
  turnCount: number;
  /** What the diarizer heard, while a person's word makes `turns` differ from it; empty for a voice made by hand. */
  heardTurns?: Span[] | null;
  /** The stretches a person said are this voice's. */
  setTurns?: Span[] | null;
  /**
   * Set on a voice left with no turns, everything it said having been given to others: it is
   * nobody's and locked until it speaks again.
   */
  silenced?: boolean | null;
  /**
   * The face seen speaking with this voice, on a video: the region of the video's own faces it is
   * (@archive/media/speaker-faces), the person it was recognised as among all the archive's faces,
   * and how surely its lips moved with the voice.
   */
  asdRegionId: string | null;
  asdPersonId: string | null;
  asdScore: number | null;
  /** Set by `assign-speakers` when the face seen speaking voted for the person it gave the voice. */
  asdAssisted?: boolean;
  personId: string | null;
  personSource: string | null;
  personConfidence: number | null;
  personAssignedAt: string | null;
  assignLocked: boolean;
  /** Set on a voice of a hidden recording that matched nobody: it starts a person once the recording is no longer hidden. */
  awaitsUnhide?: boolean | null;
};

/** The attrs of the `speakers` directory. */
export type SpeakersDirAttrs = {
  /** The turns the diarizer could tell for no voice. */
  unattributed?: Span[];
  /** The stretches a person said are nobody's, whatever was heard. */
  clearedTurns?: Span[] | null;
};

/** Where a recording's speakers live. */
export const speakersPathOf = (filePath: string): string => `${filePath}/metadata/transcript/${SPEAKERS_DIR}`;

/** A speaker's node name: `s0`, `s1`, … in the order the voices are first heard. */
export const speakerNodeName = (index: number): string => `s${index}`;

/** The recording a speaker node belongs to, from its path; undefined for any other path. */
export const fileOfSpeaker = (speakerPath: string): string | undefined => /^(.*)\/metadata\/transcript\/speakers\/[^/]+$/.exec(speakerPath)?.[1];

/** To the millisecond, as a transcript's times are written. */
const toMillis = (seconds: number): number => Math.round(seconds * 1000) / 1000;

/** `spans` in time order, those that touch or overlap as one. */
export const joinedSpans = (spans: Span[]): Span[] => {
  const out: Span[] = [];
  for (const [start, end] of [...spans].sort((a, b) => a[0] - b[0] || a[1] - b[1])) {
    const last = out.at(-1);
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else out.push([start, end]);
  }
  return out;
};

/** What is left of `spans` outside `cut`, piece by piece. */
export const withoutSpans = (spans: Span[], cut: Span[]): Span[] =>
  cut.reduce<Span[]>(
    (left, [from, to]) =>
      left.flatMap(([start, end]): Span[] => {
        if (to <= start || from >= end) return [[start, end]];
        return [...(from > start ? [[start, from] as Span] : []), ...(to < end ? [[to, end] as Span] : [])];
      }),
    spans,
  );

/** Seconds spoken in `turns`. */
const talkSecondsOf = (turns: Span[]): number => toMillis(turns.reduce((sum, [start, end]) => sum + end - start, 0));

/** One voice's turns as they came about: heard by the diarizer, and set by a person. */
export type VoiceTurns = { heard: Span[]; set: Span[] };

/** The two sources of a speaker node's turns. */
export const voiceTurnsOf = (attrs: Partial<SpeakerAttrs>): VoiceTurns => ({ heard: attrs.heardTurns ?? attrs.turns ?? [], set: attrs.setTurns ?? [] });

/** Whether a person gave this voice some of its turns, which holds it to the person it has. */
export const hasSetTurns = (attrs: { setTurns?: unknown }): boolean => Array.isArray(attrs.setTurns) && attrs.setTurns.length > 0;

/**
 * The shortest stretch left of a cut turn that makes a voice heard. A line's times and a turn's
 * differ by some tenths of a second, so a voice whose only line went to another keeps such ends.
 */
const REMNANT_SECONDS = 0.5;

/**
 * When each voice speaks: what was heard of it outside every stretch a person decided, and the
 * stretches given to it. A voice left with nothing but the ends of cut turns does not speak.
 */
export const spokenTurns = (voices: VoiceTurns[], cleared: Span[]): Span[][] => {
  const decided = [...voices.flatMap((voice) => voice.set), ...cleared];
  return voices.map(({ heard, set }) => {
    const left = withoutSpans(heard, decided);
    const untouched = new Set(heard.map(String));
    const audible = set.length > 0 || left.some((turn) => untouched.has(String(turn)) || turn[1] - turn[0] >= REMNANT_SECONDS);
    if (!audible) return [];
    return set.length > 0 ? joinedSpans([...left, ...set]) : left;
  });
};

/** The attrs saying when a voice speaks; `null` removes a key. */
export const turnAttrs = ({ heard, set }: VoiceTurns, turns: Span[]) => ({
  turns,
  talkSeconds: talkSecondsOf(turns),
  turnCount: turns.length,
  heardTurns: String(heard) === String(turns) ? null : heard,
  setTurns: set.length > 0 ? set : null,
});

/** The attrs of a voice left with no turns: nobody's, and locked, until it speaks again. */
export const SILENCED = { personId: null, personSource: null, personConfidence: null, personAssignedAt: null, assignLocked: true, silenced: true } as const;

/** The changes to a recording's voices under way, by its path: each waits for the one before. */
const changing = new Map<string, Promise<unknown>>();

/**
 * Run `change`, which reads a recording's voices and writes them back, with no other change of
 * them in between: a person's line set while new voices are being written would be lost.
 */
export const changeSpeakers = async <T>(filePath: string, change: () => Promise<T>): Promise<T> => {
  const run = (changing.get(filePath) ?? Promise.resolve()).then(change, change);
  const settled = run.then(() => {}, () => {});
  changing.set(filePath, settled);
  try {
    return await run;
  } finally {
    if (changing.get(filePath) === settled) changing.delete(filePath);
  }
};

/** Seconds two sets of turns have in common. */
const overlapSeconds = (a: Span[], b: Span[]): number => {
  let total = 0;
  for (const [as, ae] of a) {
    for (const [bs, be] of b) total += Math.max(0, Math.min(ae, be) - Math.max(as, bs));
  }
  return total;
};

/** The longest of a speaker's turns: the one to play as a sample of the voice. */
export const longestTurn = (turns: Span[]): Span | undefined =>
  turns.reduce<Span | undefined>((best, turn) => (!best || turn[1] - turn[0] > best[1] - best[0] ? turn : best), undefined);

/** What a person decided about a voice, which a new voiceprint run must not lose. */
export type HeldAssignment = {
  /** What was heard of the voice: what it is found again by. */
  turns: Span[];
  /** The stretches a person gave the voice. */
  setTurns?: Span[];
  /** What the voice was found with and its vector's size, which a held voice no new voice takes keeps. */
  detectedBy: string | null;
  detectedAt: string | null;
  capacity: number | null;
  personId: string | null;
  personSource: string | null;
  personConfidence: number | null;
  personAssignedAt: string | null;
  assignLocked: boolean;
};

/** Whether an earlier node's assignment was a person's, and so outlives a re-run. */
export const isHeld = (attrs: { personSource?: unknown; assignLocked?: unknown }): boolean => attrs.personSource === 'manual' || attrs.assignLocked === true;

/** Where the held assignments go in a re-run: onto new voices by id, and the ones kept apart. */
type CarriedOver = { onto: Map<string, HeldAssignment>; kept: HeldAssignment[] };

/**
 * The person fields each new speaker inherits from what a person decided before.
 *
 * Re-running the voiceprint moves the turns and renumbers the voices, so a held assignment
 * follows its voice by time: the pairs of a held assignment and a new speaker sharing speech are
 * taken longest overlap first, each held assignment going to the first speaker still free. One
 * whose speaker went to the same decision before it (two voices of one person the new run hears
 * as one) is carried by it. One that shares speech with no speaker still free, or with none at
 * all (the new run heard nobody there), is kept as it was, turns and all, so no re-run loses a
 * name somebody gave. The stretches a person gave a voice go with it.
 */
export const carryOver = (held: HeldAssignment[], next: VoiceSpeaker[]): CarriedOver => {
  const pairs = held.flatMap((assignment) =>
    next.map((speaker) => ({ assignment, id: speaker.id, overlap: overlapSeconds(assignment.turns, speaker.turns) })).filter((p) => p.overlap > 0)
  ).sort((a, b) => b.overlap - a.overlap);
  const onto = new Map<string, HeldAssignment>();
  const placed = new Set<HeldAssignment>();
  for (const { assignment, id } of pairs) {
    if (placed.has(assignment)) continue;
    const taken = onto.get(id);
    if (!taken) onto.set(id, assignment);
    else if (taken.personId !== assignment.personId || taken.assignLocked !== assignment.assignLocked) continue;
    else if (assignment.setTurns?.length) onto.set(id, { ...taken, setTurns: joinedSpans([...(taken.setTurns ?? []), ...assignment.setTurns]) });
    placed.add(assignment);
  }
  return { onto, kept: held.filter((assignment) => !placed.has(assignment)) };
};
