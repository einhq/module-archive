/**
 * The Google albums tab's list: the albums of the Google Photos exports staged in a category
 * (`takeout-album list`), the commands that decide on them, what a row says of one, and which rows
 * an answer still in flight may no longer bring back. Pure, so it is tested without a page.
 */
import type { TakeoutAlbum, TakeoutAlbumFileAnswer } from '@archive/staging/api';
import { countOf, shq } from '@ein/ui/lib';
import type { Noun } from './bulk.ts';
import type { Chunk, DecisionRow } from './selection-command.ts';

/** An album as a row, and as the queue of decisions knows it: named by its folder. */
export type TakeoutRow = DecisionRow & TakeoutAlbum;

/** What the tab lists: the albums to decide on, or those ignored. */
export type TakeoutState = 'open' | 'ignored';

/** Albums read at once, and at most when a long list is read again. */
const PAGE = 25;
const PAGE_MAX = 200;
/** Albums one `takeout-album ignore` names at most. */
const IGNORE_PER_COMMAND = 50;

export const ALBUMS: Noun = { one: 'album', many: 'albums' };
export const albumWord = (count: number): string => countOf(count, ALBUMS.one, ALBUMS.many);
export const photoWord = (count: number): string => countOf(count, 'photo', 'photos');

export const rowOf = (album: TakeoutAlbum): TakeoutRow => ({ ...album, name: album.path, memberCount: album.photos });

/** Read the albums of the category at `path`: the page after `cursor`, or from the start as many as are `held`. */
export const listCommand = (path: string, state: TakeoutState, cursor: string | null, held = 0): string =>
  `takeout-album list ${shq(path)}${state === 'ignored' ? ' --ignored' : ''} --limit ${cursor ? PAGE : Math.min(PAGE_MAX, Math.max(PAGE, held))}${
    cursor ? ` --cursor ${shq(cursor)}` : ''
  }`;

type Access = 'private' | 'unshared';

/** Make the album at `path` a library album, called as in Google Photos unless `name` says otherwise. */
export const createCommand = (path: string, { name, access }: { name?: string; access?: Access } = {}): string =>
  `takeout-album create ${shq(path)}${name === undefined ? '' : ` --name ${shq(name)}`}${access ? ` --access ${access}` : ''}`;

/** Add the photos of the album at `path` to the library album at `into`. */
export const addCommand = (path: string, into: string): string => `takeout-album add ${shq(path)} ${shq(into)}`;

/** Leave the albums at `paths` out of the list, or with `off` bring them back. */
export const ignoreCommands = (paths: readonly string[], off = false): string[] =>
  Array.from(
    { length: Math.ceil(paths.length / IGNORE_PER_COMMAND) },
    (_, i) => `takeout-album ignore ${paths.slice(i * IGNORE_PER_COMMAND, (i + 1) * IGNORE_PER_COMMAND).map(shq).join(' ')}${off ? ' --off' : ''}`,
  );

/** The calls that make each of `rows` an album of its own. */
export const createChunks = (rows: readonly TakeoutRow[], access?: Access): Chunk[] =>
  rows.map((row) => ({ command: createCommand(row.path, { access }), groups: [row], touched: [], decides: 1, files: row.photos }));

/** Whether any of its photos is left to make an album of. */
export const hasPhotos = (album: TakeoutAlbum): boolean => album.staged + album.library > 0;

/** Where its photos are: "42 photos: 30 in staging, 12 in the library". */
export const whereabouts = ({ photos, staged, library, missing }: TakeoutAlbum): string => {
  const places = [
    { count: staged, where: 'in staging' },
    { count: library, where: 'in the library' },
    { count: missing, where: 'no longer here' },
  ].filter(({ count }) => count > 0);
  if (places.length === 1) return `${photoWord(photos)} ${places[0].where}`;
  return `${photoWord(photos)}: ${places.map(({ count, where }) => `${count.toLocaleString()} ${where}`).join(', ')}`;
};

/** What becomes of its photos in a library album: those staged move there, those the library has are linked. */
export const filingHint = ({ staged, library }: TakeoutAlbum): string => {
  if (staged === 0) return 'The photos stay where they are in the library, and are in the new album too.';
  if (library === 0) return 'The photos leave staging for the new album.';
  return 'The photos in staging move to the new album. Those in the library stay where they are, and are in it too.';
};

/** What was done, once the photos of an album are in the library album called `title`. */
export const filedWords = ({ albums }: TakeoutAlbumFileAnswer, title: string): string => {
  const filed = albums.reduce((sum, album) => sum + album.filed, 0);
  const linked = albums.reduce((sum, album) => sum + album.linked, 0);
  if (filed + linked === 0) return `“${title}” has all of its photos already`;
  if (linked === 0) return `${photoWord(filed)} filed in “${title}”`;
  if (filed === 0) return `${photoWord(linked)} from the library linked in “${title}”`;
  return `${photoWord(filed)} filed and ${linked.toLocaleString()} from the library linked in “${title}”`;
};

/** The albums that left the list, each with the last read begun before that: one still in flight then, or older, may have it yet. */
export type Gone = ReadonlyMap<string, number>;

/** `rows` as read number `read` answered them, without those that left the list after it began. */
export const stillListed = (rows: readonly TakeoutRow[], gone: Gone, read: number): TakeoutRow[] => rows.filter((row) => (gone.get(row.name) ?? 0) < read);

/** `held` and the next page's rows after them, an album in both once. */
export const appendRows = (held: readonly TakeoutRow[], next: readonly TakeoutRow[]): TakeoutRow[] => {
  const known = new Set(held.map((row) => row.name));
  return [...held, ...next.filter((row) => !known.has(row.name))];
};
