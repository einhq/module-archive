import type { FolderScanResult, UnnamedMedia } from '@archive/camera/api';
import { isUploadFolder } from '@archive/staging/paths';
import { baseName } from '@ein/ui/lib';
import { dirOf } from './folders.ts';

/** What a group of pictures naming no camera came from, in words after "from". */
const SOURCES: Record<NonNullable<UnnamedMedia['source']>, string> = {
  'google-photos': 'Google Photos',
  scans: 'a scanner',
  phone: 'a phone',
  camera: 'a camera',
  messaging: 'a messenger',
  screenshots: 'screenshots',
};

/** What tells one group of `camera-scan --within`'s `unnamed` from another: its folder and its source. */
export const unnamedKey = (group: UnnamedMedia): string => `${group.source ?? ''}:${group.folder}`;

/**
 * How a group is written in the category at `categoryPath`: its folder's path below it, an upload
 * folder by its day ("Uploaded 2026-10-16"), and where it came from when its names say.
 */
export const unnamedLabel = (categoryPath: string, group: UnnamedMedia): { folder: string; source?: string } => {
  const segments = (dirOf(categoryPath, group.folder) ?? group.folder).split('/').filter(Boolean);
  const [first, ...rest] = segments;
  const folder = first === undefined
    ? 'The category itself'
    : isUploadFolder(first)
    ? [`Uploaded ${first.slice('upload-'.length)}`, ...rest].join(' / ')
    : segments.join(' / ');
  return { folder, ...(group.source ? { source: `from ${SOURCES[group.source]}` } : {}) };
};

/**
 * A row of the card for pictures naming no camera: one group's, or that of every group in a Google
 * Photos export, `base` the folder that holds them all.
 */
type UnnamedRow = { kind: 'folder'; group: UnnamedMedia } | { kind: 'takeout'; groups: UnnamedMedia[]; base: string };

/** The deepest folder every one of `folders` is or lies in. */
const commonFolder = (folders: string[]): string => {
  const [first, ...rest] = folders.map((folder) => folder.split('/'));
  const differs = first.findIndex((segment, i) => rest.some((other) => other[i] !== segment));
  return (differs < 0 ? first : first.slice(0, differs)).join('/');
};

/** The rows of `unnamed`: the groups in a Google Photos export as one, at the head, when there are several, and each other group on its own. */
export const unnamedRows = (unnamed: UnnamedMedia[]): UnnamedRow[] => {
  const takeout = unnamed.filter((group) => group.takeout);
  const alone = (groups: UnnamedMedia[]) => groups.map((group) => ({ kind: 'folder' as const, group }));
  if (takeout.length < 2) return alone(unnamed);
  return [{ kind: 'takeout', groups: takeout, base: commonFolder(takeout.map((group) => group.folder)) }, ...alone(unnamed.filter((group) => !group.takeout))];
};

/** How a group in an export's row is written: its folder's path below `base`, or that folder's name when it is the group's own. */
export const takeoutLabel = (base: string, group: UnnamedMedia): { folder: string; source?: string } => {
  const label = unnamedLabel(base, group);
  return group.folder === base ? { ...label, folder: baseName(base) } : label;
};

/**
 * The files answered for on the card, by path, each with the number of the first scan that knows of
 * it: infinite while the answer is still being written.
 */
export type Answered = ReadonlyMap<string, number>;

/** `answered` with `paths` in it, known to the scans from `scan` on. */
export const withAnswered = (answered: Answered, paths: readonly string[], scan: number): Answered => new Map([...answered, ...paths.map((path) => [path, scan] as const)]);

/** `answered` without `paths`, which are asked about again. */
export const withoutAnswered = (answered: Answered, paths: readonly string[]): Answered => {
  const back = new Set(paths);
  return new Map([...answered].filter(([path]) => !back.has(path)));
};

/** `answered` once scan number `scan` is on screen: what that one knew of is left to it. */
export const afterScan = (answered: Answered, scan: number): Answered => new Map([...answered].filter(([, from]) => from > scan));

/** What of a scan is still to be asked about: its rows without the files answered for since, and without the rows that leaves empty. */
export const leftOf = (found: FolderScanResult, answered: Answered): Pick<FolderScanResult, 'proposals' | 'unnamed'> => {
  const left = <T extends { paths: string[] }>(rows: T[]): T[] =>
    rows.map((row) => ({ ...row, paths: row.paths.filter((path) => !answered.has(path)) })).filter((row) => row.paths.length > 0);
  return { proposals: left(found.proposals), unnamed: left(found.unnamed) };
};
