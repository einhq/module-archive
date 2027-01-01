/**
 * Folders below a category, as the Files tab and its move dialog name them: a `dir` is the path
 * below the category's directory, `''` for the category itself. Pure, so the paths a move is sent
 * to are tested without a page.
 */

import { parseStagedPath } from '@archive/staging/paths';

/** `dir` as the page uses it: its segments joined by `/`, with empty, `.` and `..` segments left out. */
export const cleanDir = (dir: string | null | undefined): string =>
  (dir ?? '').split('/').filter((segment) => segment !== '' && segment !== '.' && segment !== '..').join('/');

/** The directory `dir` names below the category at `categoryPath`. */
export const folderPath = (categoryPath: string, dir: string): string => {
  const clean = cleanDir(dir);
  return clean === '' ? categoryPath : `${categoryPath}/${clean}`;
};

/** The `dir` of `path` below the category at `categoryPath`, or undefined for a path outside it. */
export const dirOf = (categoryPath: string, path: string): string | undefined => {
  if (path === categoryPath) return '';
  return path.startsWith(`${categoryPath}/`) ? cleanDir(path.slice(categoryPath.length + 1)) : undefined;
};

/** The folder above `dir`; the category's own `''` has none and stays. */
export const parentDir = (dir: string): string => cleanDir(dir).split('/').slice(0, -1).join('/');

/** Each folder on the way down to `dir`, as a name and the `dir` that opens it; none for the category itself. */
export const crumbs = (dir: string): { name: string; dir: string }[] => {
  const segments = cleanDir(dir).split('/').filter(Boolean);
  return segments.map((name, index) => ({ name, dir: segments.slice(0, index + 1).join('/') }));
};

const at = (path: string, under: string): boolean => path === under || path.startsWith(`${under}/`);

/**
 * Why `sources` cannot be moved into the directory `target`, or undefined when they can:
 * `into-itself` when the target is one of them or below one, `already-there` when every one of
 * them is in it already.
 */
export const moveBlocked = (target: string, sources: readonly string[]): 'into-itself' | 'already-there' | undefined => {
  if (sources.some((source) => at(target, source))) return 'into-itself';
  if (sources.length > 0 && sources.every((source) => source.slice(0, source.lastIndexOf('/')) === target)) return 'already-there';
  return undefined;
};

/** A category as its folders are named on its page: where it is, and what it is called. */
export type CategoryPlace = { path: string; label: string };

/**
 * A staged folder as the page of `category` names it: the folders above it, and its own name. The
 * category itself goes by its label; a folder of another category has that one's name before it.
 */
export const folderTrail = (category: CategoryPlace, path: string): { above: string[]; name: string } => {
  const parsed = parseStagedPath(path);
  const inside = dirOf(category.path, path);
  if (inside === '') return { above: [], name: category.label };
  const segments = inside === undefined ? [parsed?.category ?? '', ...cleanDir(parsed?.rest).split('/')].filter(Boolean) : inside.split('/');
  return { above: segments.slice(0, -1), name: segments.at(-1) ?? path };
};

/** Whether `name` can be a new folder's name: one path segment, not `.` or `..`. */
export const isFolderName = (name: string): boolean => name !== '' && name !== '.' && name !== '..' && !name.includes('/');

/** The Files tab's `?view=` that shows every entry of the folder, whatever its type; without it, its media. */
export const NODES_VIEW = 'nodes';

/** The page of `category`, on the tab it opens on. */
export const categoryRoute = (category: string): string => `/staging?${new URLSearchParams({ c: category })}`;

/** The Files tab of `category`, at the folder `dir` below it (none: the category itself), in the Nodes view when asked. */
export const filesRoute = (category: string, dir = '', nodes = false): string => {
  const params = new URLSearchParams({ c: category, tab: 'files' });
  if (dir) params.set('dir', dir);
  if (nodes) params.set('view', NODES_VIEW);
  return `/staging?${params}`;
};

/** The Files tab at the staged folder `path`, whichever category it is in, in the Nodes view when asked; undefined for a path that is not one. */
export const folderRoute = (path: string, nodes = false): string | undefined => {
  const parsed = parseStagedPath(path);
  return parsed?.area === 'files' && parsed.category !== undefined ? filesRoute(parsed.category, parsed.rest, nodes) : undefined;
};
