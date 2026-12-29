/**
 * What the Albums page starts with: the newest albums, those of this time of the year in the years
 * before, and a shelf for each of the labels most of them carry.
 */

import { compareNames } from '@ein/ui/lib';
import type { AlbumListItem } from '@archive/media/api';
import { byDate, dateKeyOf } from './album-facets.ts';

type AlbumShelf = {
  title: string;
  albums: AlbumListItem[];
  /** The label its albums carry, and how many carry it. */
  label?: string;
  total?: number;
};

const NEWEST = 20;
const OF_LABEL = 20;
/** The fewest albums a label has a shelf for, and how many labels have one. */
const MIN_LABELLED = 4;
const LABELS = 12;

const DAY = 86_400_000;
/** How many days before and after today are this time of the year. */
const SEASON = 6;
const SEASON_YEARS = 16;
/** One that went on for longer is not of a time of the year. */
const MAX_DAYS = 12;
/** What was this recently is among the newest. */
const RECENT = 180 * DAY;

/** A label as a title: `family_album` is Family album. */
export const labelTitle = (label: string): string => {
  const words = label.replaceAll('_', ' ').trim();
  return words.charAt(0).toLocaleUpperCase() + words.slice(1);
};

/** The time of a `YYYY-MM-DD`, or undefined for less of a date. */
const dayOf = (date: string | undefined): number | undefined => date?.length === 10 ? Date.parse(date) : undefined;

/** The largest album from around this day in each of the years before, the latest year first. */
const thisTimeOfYear = (newest: readonly AlbumListItem[], now: Date): AlbumListItem[] => {
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const largest = new Map<string, AlbumListItem>();
  for (const album of newest) {
    const key = dateKeyOf(album);
    const start = dayOf(key);
    if (start === undefined || today - start < RECENT) continue;
    const end = dayOf(dateKeyOf({ timeStart: album.timeEnd })) ?? start;
    if (end - start >= MAX_DAYS * DAY) continue;
    // Its day in this year and the ones around it: New Year's Eve is this time of the year on 2 January.
    const [, month, day] = key!.split('-').map(Number);
    const near = [-1, 0, 1].some((years) => Math.abs(Date.UTC(now.getFullYear() + years, month - 1, day) - today) <= SEASON * DAY);
    const year = key!.slice(0, 4);
    if (near && (album.itemCount ?? 0) > (largest.get(year)?.itemCount ?? -1)) largest.set(year, album);
  }
  return [...largest.values()].slice(0, SEASON_YEARS);
};

export const albumShelves = (albums: readonly AlbumListItem[], now: Date): AlbumShelf[] => {
  const newest = albums.toSorted(byDate('newest'));
  const labelled = Map.groupBy(newest.flatMap((album) => (album.labels ?? []).map((label) => ({ label, album }))), ({ label }) => label);
  return [
    { title: 'Newest', albums: newest.slice(0, NEWEST) },
    { title: 'This time of year', albums: thisTimeOfYear(newest, now) },
    ...[...labelled]
      .filter(([, of]) => of.length >= MIN_LABELLED)
      .toSorted(([a, of], [b, others]) => others.length - of.length || compareNames(a, b))
      .slice(0, LABELS)
      .map(([label, of]) => ({ title: labelTitle(label), albums: of.slice(0, OF_LABEL).map(({ album }) => album), label, total: of.length })),
  ].filter((shelf) => shelf.albums.length > 0);
};
