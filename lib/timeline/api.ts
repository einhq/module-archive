/**
 * What the timeline commands answer with (`@archive/timeline/api`): what an entry is. How a page
 * boundary is encoded is `paging.ts`. Import-free, like every command API.
 *
 * Every source produces entries keyed on the same two fields — an ISO date
 * string and a key unique across the whole feed — because that pair is what
 * lets several unrelated sources be merged and paged as one list.
 */

export const TIMELINE_KINDS = ['album', 'auto-album', 'anniversary', 'birth', 'death', 'birthday', 'event', 'move', 'track'] as const;
export type TimelineKind = typeof TIMELINE_KINDS[number];

export const isTimelineKind = (value: string): value is TimelineKind => (TIMELINE_KINDS as readonly string[]).includes(value);

/**
 * How many occurrences of a recurring thing to synthesize.
 *
 * The same three settings answer for birthdays and for wedding anniversaries,
 * because it is the same question about both: every year, only the round
 * numbers, or none. They are separate flags all the same — an archive whose
 * every birthday is wanted does not necessarily want every anniversary.
 */
export const RECURRENCE_MODES = ['all', 'milestone', 'none'] as const;
export type RecurrenceMode = typeof RECURRENCE_MODES[number];

export type TimelineCover = {
  path: string;
  /** A `thumbnails/` rendition exists, so the UI can ask for one. */
  thumb: boolean;
};

export type TimelineEntry = {
  kind: TimelineKind;
  /** Unique across the feed and stable across pages; see `entryKey`. */
  key: string;
  /** ISO date, possibly partial (`YYYY`, `YYYY-MM`). Orders the feed. */
  date: string;
  /**
   * A more precise form of `date` found while enriching — `1815` turning out to
   * be `1815-03-04`. Display only: ordering and paging stay on `date`, which is
   * the indexed value.
   */
  exactDate?: string;
  /** How sure `date` is (`about`, `before`, `after`); absent when it is what happened. */
  dateQualifier?: 'about' | 'before' | 'after';
  /** The far end of a span, for albums and tracks. */
  endDate?: string;
  /** The node this entry is about. */
  path: string;
  /** Composed by the command — never read from a stored name, except `generic` events. */
  title: string;
  /** The person, album or location an event hangs off. */
  ownerPath?: string;
  /** Everyone the entry is about, so a card can link each of them. */
  people?: string[];
  description?: string;
  /** Path of the event's `position` node. */
  location?: string;
  count?: number;
  points?: number;
  age?: number;
  /** Which occurrence this is: the age, or the years a couple has been together. */
  years?: number;
  eventType?: string;
  /** Where the event was read, for an event file that names its sources. */
  citations?: EventCitation[];
  cover?: TimelineCover;
};

/**
 * Where an event was read: the source's title (a church book, an archive's image id, a note of
 * one's own), where in it (`page`), and what the citation itself says (`note`). `file` is the
 * kept file it names, one of the person's sources, as `person-timeline` finds it.
 */
export type EventCitation = { title: string; page?: string; note?: string; file?: string };

/**
 * `anniversaries`: a birthday, a memorial or a wedding anniversary falling around a day, as
 * `events-anniversaries` finds them for Home, with what a card needs to draw one of its own.
 */
export type AnniversaryEntry = {
  /** `birthday`, `death` for a memorial, `anniversary` for a wedding. */
  kind: TimelineKind;
  /** The day it falls on this time, `YYYY-MM-DD`. */
  date: string;
  /** Signed days from the day asked about: negative has just passed, 0 is that day. */
  daysAway: number;
  /** Which one it is: the age, or the years married. */
  years: number;
  /** A round number, by the timeline's own milestone rule. */
  milestone: boolean;
  /** The sentence it is said in: "Anna Andersson turns 40". */
  title: string;
  /** The person it is about, or for a wedding the partnership. */
  path: string;
  /** Whose faces it shows: both partners for a wedding, else the person. */
  people: string[];
};
