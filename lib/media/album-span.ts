/**
 * An album's time span: its media's, from the first capture to the last, reaching out to the days
 * it was set by hand to start and end on (`spanStart`, `spanEnd`) and to the first and last fix of
 * the trip it was made (`trip`, `@archive/media/trip-album`). A trip starts before its first
 * photo — the drive out, the flight — and the span is what the album's map draws routes for
 * (ein/core#468). An album of a trip has a span with no photos at all.
 *
 * A hand-set end only ever widens the span. It is kept while it lies beyond the media and dropped
 * once a capture reaches it, so the span follows the media from then on.
 */

import type { Command } from '@ein/client';
import { albumMembers, everyonesAccess } from '@archive/media/album-members';
import type { AlbumSpanRow, AlbumTrip } from '@archive/media/api';
import { NODE_TYPE_ALBUM } from '@archive/media/types';

/**
 * Earliest plausible capture date; the first surviving photograph is 1826, the
 * same floor `@archive/media/exif-date` applies to a parsed date. A member dated
 * before it, a dead camera clock's year zero say, would otherwise date the whole
 * album there, whatever importer wrote it.
 */
const MIN_CAPTURE_DATE = '1826';

/** A hand-set end is a day, `YYYY-MM-DD`. */
export const SPAN_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The attrs a span is set by hand with. */
export const SPAN_KEYS = ['spanStart', 'spanEnd'] as const;

/** The media's own span: the first and last capture, and how many members there are. */
type MediaSpan = { mediaStart?: string; mediaEnd?: string; mediaCount: number };

/**
 * The span of an album's media, by listing it: every member, stacked photos included, since a
 * stack hides a photo from the grid but not from the album. Hidden media is left out
 * (`everyonesAccess`): the span is written for everyone who reads the album.
 */
export const mediaSpan = async (cmd: Command, path: string): Promise<MediaSpan> => {
  const { members } = await albumMembers(cmd, path, await everyonesAccess(cmd, path));
  // Ordered and floored on the **instant** (`takenAtUtc`), reported as the **wall clock**
  // (`takenAt`). Which member is earliest is a question about when; what an album's span *says*
  // is a question about the calendar — and it has to be the second, because the global timeline
  // merges these spans with births, moves and events, whose dates are wall clocks and are
  // routinely no more precise than a year (core's `timeline/entry.ts`).
  const dated = members
    .map(({ node }) => ({ instant: node.attrs.takenAtUtc, wallClock: node.attrs.takenAt }))
    .filter((member): member is { instant: string; wallClock: string } =>
      typeof member.instant === 'string' && member.instant >= MIN_CAPTURE_DATE && typeof member.wallClock === 'string'
    )
    .sort((a, b) => a.instant < b.instant ? -1 : a.instant > b.instant ? 1 : 0);
  if (dated.length === 0) return { mediaCount: members.length };
  return { mediaStart: dated[0].wallClock, mediaEnd: dated[dated.length - 1].wallClock, mediaCount: members.length };
};

const day = (attr: unknown): string | undefined => typeof attr === 'string' && SPAN_DAY.test(attr) ? attr : undefined;

/** An instant as the wall clock in `timezone`, `YYYY-MM-DDTHH:MM:SS`, as a capture's `takenAt` is. */
const wallClock = (iso: string, timezone: string): string | undefined => {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return undefined;
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(ms).map((part) => [part.type, part.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}`;
};

/** The first and last fix of the album's trip, as wall clocks where its camera was; none without a trip. */
const tripSpan = (attr: unknown): { start: string; end: string } | undefined => {
  const trip = attr as Partial<AlbumTrip> | null | undefined;
  if (!trip || typeof trip.start !== 'string' || typeof trip.end !== 'string') return undefined;
  const timezone = typeof trip.timezone === 'string' && trip.timezone ? trip.timezone : 'UTC';
  try {
    const start = wallClock(trip.start, timezone);
    const end = wallClock(trip.end, timezone);
    return start && end ? { start, end } : undefined;
  } catch {
    // A timezone Intl does not know.
    return undefined;
  }
};

const earliest = (...values: (string | undefined)[]): string | undefined => values.filter((value) => value !== undefined).sort()[0];
const latest = (...values: (string | undefined)[]): string | undefined => values.filter((value) => value !== undefined).sort().pop();

/**
 * The span an album has, from its media, the ends set on it and its trip. A hand-set start is kept
 * while its day is before the media's first, a hand-set end while its day is after the media's
 * last; an album with nothing dated takes them as they are. The trip widens the span past both.
 */
const albumSpan = (media: MediaSpan, attrs: Record<string, unknown>): Omit<AlbumSpanRow, 'path'> => {
  const firstDay = media.mediaStart?.slice(0, 10);
  const lastDay = media.mediaEnd?.slice(0, 10);
  const start = day(attrs.spanStart);
  const end = day(attrs.spanEnd);
  const spanStart = start && (!firstDay || start < firstDay) ? start : undefined;
  const spanEnd = end && (!lastDay || end > lastDay) ? end : undefined;
  const trip = tripSpan(attrs.trip);
  return {
    ...media,
    timeStart: earliest(spanStart ?? media.mediaStart, trip?.start) ?? spanEnd,
    timeEnd: latest(spanEnd ?? media.mediaEnd, trip?.end) ?? spanStart,
    spanStart,
    spanEnd,
  };
};

/** The attrs an album's span is written to, and the hand-set ends it drops once the media reach them. */
const WRITTEN = ['timeStart', 'timeEnd', 'mediaCount', 'spanStart', 'spanEnd'] as const;

/** True when the node's stored span already matches what was just computed. */
const isCurrent = (attrs: Record<string, unknown>, span: Omit<AlbumSpanRow, 'path'>): boolean => WRITTEN.every((key) => attrs[key] === span[key]);

/**
 * One album's span, written unless `dryRun`. Undefined for a node that is not an album, and for
 * one whose span is already current — unless `dryRun`, which answers every album it reads.
 */
export const writeAlbumSpan = async (cmd: Command, path: string, dryRun = false): Promise<AlbumSpanRow | undefined> => {
  const node = await cmd.sys.vfs.get(cmd.access, path);
  if (node.type !== NODE_TYPE_ALBUM) return undefined;

  const attrs = node.attrs as Record<string, unknown>;
  const span = albumSpan(await mediaSpan(cmd, path), attrs);
  if (dryRun) return { path, ...span };
  if (isCurrent(attrs, span)) return undefined;

  await cmd.sys.vfs.update(cmd.access, path, {
    attrs: Object.fromEntries(WRITTEN.map((key) => [key, span[key] ?? null])),
  });
  return { path, ...span };
};
