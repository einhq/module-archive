/**
 * What a person sets about an album, as the forms that make and edit one hold it, and the commands
 * that write what differs. Pure, so what is sent is tested without a page.
 */
import { shq } from '@ein/ui/lib';

/** One of an album's neighbours in a series: where it is and what it is called. */
export type SeriesNeighbour = { path: string; title: string };

export type AlbumDetails = {
  description: string;
  /** The days its span starts and ends on, `YYYY-MM-DD`; null for none. */
  start: string | null;
  end: string | null;
  previous?: SeriesNeighbour;
  next?: SeriesNeighbour;
};

export const NO_DETAILS: AlbumDetails = { description: '', start: null, end: null };

/** The days of an album's first and last capture, which its span may reach out past; null while nothing is dated. */
export type MediaDays = { first: string | null; last: string | null };

/** The day a time falls on, as the date fields spell it; null for none, or for one known only to its month or year. */
export const dayOf = (time?: string): string | null => time && /^\d{4}-\d{2}-\d{2}/.test(time) ? time.slice(0, 10) : null;

/** The first and last day among `times`. */
export const daysOf = (times: readonly (string | undefined)[]): MediaDays => {
  const days = times.flatMap((time) => dayOf(time) ?? []).sort();
  return { first: days[0] ?? null, last: days.at(-1) ?? null };
};

/**
 * The `album set` calls that take the album at `path` from `from` to `to`, one for each thing that
 * differs. An end of the span emptied or set on the media's own day is cleared, so it follows the
 * media again; a span moved later takes its new end first, so the start is never set past the old
 * one.
 */
export function detailCommands(path: string, from: AlbumDetails, to: AlbumDetails, media: MediaDays): string[] {
  const set = (key: string, value: string) => `album set ${shq(path)} ${key} ${shq(value)}`;
  const end = (key: string, before: string | null, after: string | null, day: string | null) => after === before ? [] : [set(key, !after || after === day ? '' : after)];
  const start = end('spanStart', from.start, to.start, media.first);
  const stop = end('spanEnd', from.end, to.end, media.last);
  return [
    ...(to.description.trim() === from.description ? [] : [set('description', to.description.trim())]),
    ...(to.start && from.end && to.start > from.end ? [...stop, ...start] : [...start, ...stop]),
    ...(to.previous?.path === from.previous?.path ? [] : [set('previous', to.previous?.path ?? '')]),
    ...(to.next?.path === from.next?.path ? [] : [set('next', to.next?.path ?? '')]),
  ];
}

/** The `label` calls that give the node at `path` the labels `to` in place of `from`. */
export function labelCommands(path: string, from: readonly string[], to: readonly string[]): string[] {
  const added = to.filter((label) => !from.includes(label));
  const removed = from.filter((label) => !to.includes(label));
  return [
    ...(added.length > 0 ? [`label add ${shq(path)} ${added.map(shq).join(' ')}`] : []),
    ...(removed.length > 0 ? [`label remove ${shq(path)} ${removed.map(shq).join(' ')}`] : []),
  ];
}
