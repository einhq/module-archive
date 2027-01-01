/**
 * What the Highlights page asks `highlights` for. It is kept in the page's address, which the form
 * that makes the album is given too, so that both choose the same pictures.
 */

import { ALBUMS_ROOT } from '@archive/paths';
import { shq } from '@ein/ui/lib';

export type HighlightsChoice = {
  /** A year, a month or a day: `YYYY`, `YYYY-MM` or `YYYY-MM-DD`. */
  period: string;
  /** The people whose cameras count, by path; everyone's when empty. */
  owners: string[];
  /** How many to choose at most; as many as the command does by itself when undefined. */
  count?: number;
  /** Choose from the reader's staging area too. */
  staging: boolean;
  /** Events to leave out, and to keep though they would be left out, by path. */
  exclude: string[];
  include: string[];
};

export const PERIOD_PARAM = 'period';
/** Every parameter a choice is kept in. */
export const CHOICE_PARAMS: readonly string[] = [PERIOD_PARAM, 'owner', 'count', 'staging', 'exclude', 'include'];
/** The most `highlights --count` takes. */
export const MAX_HIGHLIGHTS = 1000;

/** The last year that is over or nearly so: this one from December on. */
const latestYear = (now: Date): string => String(now.getMonth() === 11 ? now.getFullYear() : now.getFullYear() - 1);

export const choiceFromParams = (params: URLSearchParams, now = new Date()): HighlightsChoice => {
  const period = params.get(PERIOD_PARAM) ?? '';
  const count = Number(params.get('count') ?? '');
  return {
    period: /^\d{4}(-\d{2}){0,2}$/.test(period) ? period : latestYear(now),
    owners: params.getAll('owner'),
    ...(Number.isInteger(count) && count > 0 && count <= MAX_HIGHLIGHTS ? { count } : {}),
    staging: params.has('staging'),
    exclude: params.getAll('exclude'),
    include: params.getAll('include'),
  };
};

export const paramsFromChoice = ({ period, owners, count, staging, exclude, include }: HighlightsChoice): URLSearchParams =>
  new URLSearchParams([
    [PERIOD_PARAM, period],
    ...owners.map((owner) => ['owner', owner]),
    ...(count ? [['count', String(count)]] : []),
    ...(staging ? [['staging', '1']] : []),
    ...exclude.map((path) => ['exclude', path]),
    ...include.map((path) => ['include', path]),
  ]);

export const highlightsCommand = ({ period, owners, count, staging, exclude, include }: HighlightsChoice): string =>
  [
    `highlights ${shq(period)}`,
    ...owners.map((owner) => `--owner=${shq(owner)}`),
    ...(count ? [`--count=${count}`] : []),
    ...(staging ? ['--staging'] : []),
    ...exclude.map((path) => `--exclude=${shq(path)}`),
    ...include.map((path) => `--include=${shq(path)}`),
  ].join(' ');

const isAlbum = (path: string): boolean => path.startsWith(`${ALBUMS_ROOT}/`) && !path.slice(ALBUMS_ROOT.length + 1).includes('/');

/**
 * The choice made from other people's cameras, or with or without staging. An event that is no album
 * goes by its first picture, which may no longer be one to choose from, so what was said of those
 * events is dropped.
 */
export const chooseFrom = (choice: HighlightsChoice, from: Partial<Pick<HighlightsChoice, 'owners' | 'staging'>>): HighlightsChoice => ({
  ...choice,
  ...from,
  exclude: choice.exclude.filter(isAlbum),
  include: choice.include.filter(isAlbum),
});

/** The choice with the event at `path` left out. */
export const leaveOut = (choice: HighlightsChoice, path: string): HighlightsChoice => ({
  ...choice,
  exclude: [...new Set([...choice.exclude, path])],
  include: choice.include.filter((other) => other !== path),
});

/**
 * The choice with an event that was left out back in it: no longer named by what named it (`asked`),
 * and kept though it may be a sad one.
 */
export const bringBack = (choice: HighlightsChoice, { path, asked = [] }: { path: string; asked?: string[] }): HighlightsChoice => ({
  ...choice,
  exclude: choice.exclude.filter((other) => !asked.includes(other)),
  include: [...new Set([...choice.include, path])],
});

const monthFormat = new Intl.DateTimeFormat('en', { month: 'long', timeZone: 'UTC' });

/** The months of a year as a picker offers them: `01` is January. */
export const MONTHS = Array.from({ length: 12 }, (_, month) => ({
  value: String(month + 1).padStart(2, '0'),
  label: monthFormat.format(Date.UTC(2000, month, 1)),
}));

/** "2025", "July 2025" or "4 July 2025". */
export const periodName = (period: string): string => {
  const [year, month, day] = period.split('-');
  const name = MONTHS.find(({ value }) => value === month)?.label;
  return [day && Number(day), name, year].filter(Boolean).join(' ');
};
