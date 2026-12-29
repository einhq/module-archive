/**
 * What the people area's commands answer with under `JSON_OUTPUT=1`, as types.
 *
 * The command API's other half: the UI and other modules import these (`@archive/people/api`) instead of
 * restating the shapes, and each command checks its answer against them. Imports only other
 * type-only files, so a browser can import it without type-checking the module.
 */

import type { EventCitation, TimelineEntry } from '@archive/timeline/api';
import type { NodeOwnership } from '@ein/api';
import type { SourceFile } from '@archive/sources/api';
import type { DateQualifier } from '@archive/people/date-qualifier';
import type { Storyboard } from '@media/api';

export type PersonFace = {
  /** The region. Its crop is `<facePath>/image.avif`; a row does not repeat it, since a page is held under a byte budget. */
  facePath: string;
  /** A version of the crop's bytes, for its URL (`?v=`): a crop cut again keeps its path. Absent on crops cut before it was kept. */
  cropVersion?: string;
  /** A detected face with a vector; false for a box a human drew or an import carried (a tag). */
  hasFace: boolean;
  /** The photo the face was cut from; absent when the face sits somewhere unexpected. */
  filePath?: string;
  fileId?: string;
  takenAt?: string;
  /** The date `takenAt` falls on, in a list sorted by time: `YYYY-MM-DD`, or less where less is known. */
  date?: string;
  /** The photo's type and stored size, for opening it in the lightbox. */
  mimetype?: string;
  width?: number;
  height?: number;
  angle?: number;
  /** The crop's own pixel size, so the grid lays it out before it loads. */
  cropWidth?: number;
  cropHeight?: number;
  /** Head pose in degrees: `yaw` left/right, `pitch` up/down, `roll` tilt; all 0 faces the camera. */
  pose?: { pitch: number; yaw: number; roll: number };
  confidence: number;
  personSource?: string;
  /** Set while the face's person is in question: somebody asked, or an audit found another person nearer. */
  doubt?: FaceDoubtView;
};

/** Why a face is doubtful: who questioned it, or who it looks like and how much more than its own person. */
export type FaceDoubtView =
  | { markedBy: string; markedAt: string }
  | {
    likePersonId: string;
    likeName: string;
    /** Absent when the person cannot be reached. */
    likePath?: string;
    /** Cosine similarity to the other person's nearest named face. */
    similarity: number;
    /** Cosine similarity to this person's nearest named face. */
    ownSimilarity: number;
  };

export type FacePerson = {
  id: string;
  path: string;
  name: string;
  unnamed: boolean;
  faceCount: number;
};

/** How many faces of a list each year, month and day holds. */
export type FaceDates = {
  years: { year: number; count: number }[];
  months: { key: string; count: number }[];
  days: { key: string; count: number }[];
};

export type FaceListResult = {
  person: FacePerson;
  /** Faces in the list asked for: all of the person's, or only the doubtful ones. */
  total: number;
  /** The person's faces that carry a doubt, whichever list was asked for. */
  doubtful: number;
  offset: number;
  /** With `--sort newest`: the whole list's dates. */
  dates?: FaceDates;
  /** Where the next page starts; absent on the last one. */
  nextOffset?: number;
  faces: PersonFace[];
};

/** One voice of a recording that is the person: its speaker node, and its longest turn to play. */
export type PersonVoice = {
  voicePath: string;
  /** The recording this was heard in; absent when the node sits somewhere unexpected. */
  filePath?: string;
  fileId?: string;
  start: number;
  end: number;
  /** How long the person speaks in the recording, and in how many turns. */
  talkSeconds: number;
  turnCount: number;
  speaker?: string;
  personSource?: string;
  takenAt?: string;
  /** The recording's kind (`audio/…`, `video/…`), so a player knows which rendition to fetch. */
  mimetype?: string;
  /** A video recording's storyboard, whose tiles show the voice's turn. */
  storyboard?: Storyboard;
};

export type VoicePerson = {
  id: string;
  path: string;
  name: string;
  unnamed: boolean;
  voiceCount: number;
  /** Recordings the person is heard in, which is the number worth showing. */
  recordingCount: number;
};

export type VoiceListResult = { person: VoicePerson; total: number; offset: number; voices: PersonVoice[] };

export type UnknownFaceThumb = {
  /** The region; its crop is the child `image.avif`, and may be absent. */
  facePath: string;
  /** A version of the crop's bytes, for its URL (`?v=`): a crop cut again keeps its path. Absent on crops cut before it was kept. */
  cropVersion?: string;
  fileId?: string;
  confidence: number;
};

export type UnknownPerson = {
  id: string;
  path: string;
  name: string;
  faceCount: number;
  /** Recordings the person is heard in: a person found by voice may have no face at all. */
  voiceCount: number;
  createdAt?: string;
  faces: UnknownFaceThumb[];
  /** The recordings they speak longest in, as many as faces were asked for, each with its sample. */
  voices: UnknownVoiceThumb[];
};

/**
 * A voice on a card: the recording, its longest turn to play, the recording's kind, and a video's
 * storyboard for a picture of the turn.
 */
export type UnknownVoiceThumb = { voicePath: string; filePath?: string; start: number; end: number; mimetype?: string; storyboard?: Storyboard };

/** `total` counts every match of the filter; `nextOffset` is absent on the last page. */
export type UnknownListResult = { total: number; offset: number; nextOffset?: number; people: UnknownPerson[] };

/** `person-discard`: the people removed, with how many regions and voices each one let go. */
export type DiscardResult = {
  ok: boolean;
  discarded: { path: string; regions: number; voices: number }[];
  failed: { person: string; error: string }[];
  dryRun: boolean;
};

/**
 * `person-prune`: of the `unnamed` people, how many were removed for having no face of
 * `minConfidence`, and how many `faces` that left without a person; how many would be, unless
 * `applied`. `kept` counts those with only such faces that stay: one somebody `placed`, a `voice`,
 * something written on or linked to them (`described`), a face the caller cannot reach
 * (`unreached`), in a trash or hidden, or who `changed` during the run.
 */
export type PruneResult = {
  minConfidence: number;
  unnamed: number;
  removed: number;
  faces: number;
  kept: { placed: number; voice: number; described: number; unreached: number; changed: number };
  failed: { person: string; error: string }[];
  applied: boolean;
};

/** One way of reaching a person — an address, a phone number, a handle. */
export type PersonContact = { type: string; data: string };

/** A fact about a person that is not an event, as a key and its value: `Occupation`, `Farmer`. */
export type PersonDetail = { key: string; value: string };

/**
 * Completed years, and whether that is the age they reached.
 *
 * `approx` is set when the birth date has no day, where the count can be off by
 * one — a header showing it should say so rather than assert a number it
 * guessed.
 */
type PersonAge = { years: number; approx: boolean; atDeath: boolean };

/** A parent, partner or child. `role` is already gender-resolved by the server. */
type PersonRelation = { role: string; path: string; name?: string; kind?: string; from?: string; to?: string };

/** A location they lived, and when. An open `to` is where they live now. */
export type PersonHome = { path: string; name?: string; from?: string; to?: string };

type PersonEvent = { name: string; eventType: string; date?: string; dateQualifier?: DateQualifier; position?: string; description?: string; citations?: EventCitation[] };

/** `person-add-event`: the event file it wrote, under a name it chose when given none. */
export type PersonAddEventAnswer = { ok: true; path: string };

/** One named person as `person-list` answers: who, and how much of the archive shows them. */
export type PersonListEntry = {
  /** The directory name under `/people` — the route param. */
  id: string;
  path: string;
  name: string;
  fullname?: string;
  /** The name they were born with, where it is not the one they go by: a surname taken at marriage. */
  birthname?: string;
  born?: string;
  died?: string;
  /** How sure `born` and `died` are; absent when exact. */
  bornQualifier?: DateQualifier;
  diedQualifier?: DateQualifier;
  /** With `--sort family`: what they are to the reader (`mother`), in the archive's language (`mor`), for the reader and their close family. */
  relation?: string;
  /** Files of the library with a face, box or voice of theirs, each once (`picturesByPerson`); not counted for `--sort family`. */
  pictures?: number;
  /** Where their portrait is: the picture, or a face cut out of one, that their cover links to. */
  cover?: string;
};

/** Everything `person-info` knows about one person. */
export type PersonInfo = {
  /** The directory name under `/people` — the route param. */
  path: string;
  name: string;
  fullname?: string;
  birthname?: string;
  gender?: string;
  born?: string;
  died?: string;
  /** How sure `born` and `died` are; absent when exact. */
  bornQualifier?: DateQualifier;
  diedQualifier?: DateQualifier;
  age?: PersonAge;
  contact?: PersonContact[];
  details?: PersonDetail[];
  allergies?: string;
  description?: string;
  relations: PersonRelation[];
  homes: PersonHome[];
  events: PersonEvent[];
  /** The files that describe them, such as a GEDCOM file they were imported from. */
  sources: SourceFile[];
  /** How many files and folders are in their `files/`; absent when they have no such folder. */
  files?: number;
  /** Mode and owner of the person node, for deciding what to offer editing on. */
  ownership: NodeOwnership;
};

export type FamilyNode = {
  path: string;
  name: string;
  fullname?: string;
  gender?: string;
  born?: string;
  died?: string;
  /** How sure `born` and `died` are; absent when exact. */
  bornQualifier?: DateQualifier;
  diedQualifier?: DateQualifier;
  /** Drawn parents — always a subset of `parentCount`. */
  parents: string[];
  /** The drawn parents who are not blood parents, by path: `foster`, `adoptive` or `step`. */
  parentKinds?: Record<string, string>;
  children: string[];
  partners: FamilyPartner[];
  /** Every parent, including the ones outside the slice. */
  parentCount: number;
  childCount: number;
};

export type GraphResponse = { root: string; nodes: Record<string, FamilyNode> };

/** One partner tie, as the graph reports it. */
type FamilyPartner = { path: string; kind?: string; from?: string; to?: string };

/** `person-timeline`: one life as the corpus-wide `timeline` would show it. */
export type PersonTimeline = {
  /** The person's path. */
  person: string;
  name: string;
  entries: TimelineEntry[];
};

/** `location-timeline`: what happened at one location, in the same entries. */
export type LocationTimeline = {
  /** The location's path. */
  location: string;
  name: string;
  entries: TimelineEntry[];
};

/** The life events `person-stats` counts, as the stats page names its series. */
export const LIFE_EVENT_KINDS = ['births', 'engagements', 'marriages', 'deaths'] as const;
export type LifeEventKind = typeof LIFE_EVENT_KINDS[number];

/** `person-stats`: life events folded into calendar months across every year. */
export type LifeEventStats = {
  months: Array<{ month: number } & Record<LifeEventKind, number>>;
  totals: Record<LifeEventKind, number>;
  /** Events dated only to the year: counted in the totals, in no month. */
  withoutMonth: Record<LifeEventKind, number>;
};

/**
 * How an individual was found among the archive's people: chosen by whoever imports, linked by an
 * earlier import of the same file (`source`) or by a `_UID`, fitted by names and dates, or by
 * names and a relative who matched already.
 */
export type GedcomMatchHow = 'chosen' | 'source' | 'uid' | 'name-date' | 'relatives';

/** What is said of one individual before an import: they are `person`, a new person, or left out. */
export type GedcomChoice = { kind: 'person'; person: string } | { kind: 'new' } | { kind: 'skip' };

/** A person's names, gender and dates, as a GEDCOM plan shows them. */
type GedcomPlanAttrs = {
  name: string;
  fullname?: string;
  birthname?: string;
  gender?: string;
  born?: string;
  died?: string;
  bornQualifier?: DateQualifier;
  diedQualifier?: DateQualifier;
};

/** One individual of the file in a `gedcom-read` plan. Relatives are the file's, by xref. */
type GedcomPlanIndividual = GedcomPlanAttrs & {
  xref: string;
  parents: string[];
  children: string[];
  partners: string[];
  /** Matched to `person`, made a new person, or left out (chosen so, or with no name). */
  action: 'match' | 'new' | 'skip';
  /** Whether the action is one asked for (`--match`, `--new`, `--skip`) rather than found. */
  chosen: boolean;
  person?: string;
  how?: GedcomMatchHow;
  /**
   * The archive's people who could be them, best first, whoever they are matched to; then, marked
   * `loose`, people of a like name (a given name and a surname shared among other words), which the
   * import never takes unless chosen.
   */
  candidates: { person: string; score: number; loose?: boolean }[];
};

/** One person of the archive in a `gedcom-read` plan. Relatives are paths, also of people the plan leaves out. */
export type GedcomPlanPerson = GedcomPlanAttrs & {
  parents: string[];
  children: string[];
  partners: string[];
  /** Whether the import, as whoever runs it, may change them. */
  writable: boolean;
};

/** `gedcom-stage`: where a staged GEDCOM file waits to be imported, and what it holds. */
export type GedcomStageResult = { path: string; individuals: number; families: number };

/** `gedcom-read`: who each individual of a GEDCOM file would be if it were imported now. */
export type GedcomPlan = {
  /** The file read. */
  file: string;
  /** Where its people's links point: where it is kept, once imported. */
  source: string;
  individuals: GedcomPlanIndividual[];
  /** By path: everyone matched or a candidate, and the parents, children and partners of everyone matched. */
  people: Record<string, GedcomPlanPerson>;
};

/** `gedcom-import`: who each individual of the file is in the archive, and what was added. */
export type GedcomImportResult = {
  /** Where the file is kept. */
  source: string;
  individuals: number;
  families: number;
  /** Individuals found among the archive's people, and how. */
  matched: { xref: string; name: string; person: string; how: GedcomMatchHow }[];
  /** Individuals nobody in the archive was, each a person made for them. */
  created: { xref: string; name: string; person: string }[];
  /** Individuals, or relations of theirs, left out, and why. */
  skipped: { xref: string; reason: string }[];
  /** Parent and partner relations added. */
  parents: number;
  partners: number;
  /** Events written on people, and residences made homes. */
  events: number;
  homes: number;
  /** Citations added to events the archive had already. */
  citations: number;
  dryRun: boolean;
};
