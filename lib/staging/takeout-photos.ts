/**
 * Where the photos of a Google Photos export's albums are now (`@archive/staging/takeout-albums` keeps
 * which photos each holds): by checksum in the library and in the user's staging area, then by the one
 * kept in its place when it was dropped as a look-alike. What `takeout-album list` answers.
 */
import type { StagingAlbumRef, TakeoutAlbum, TakeoutAlbumPage, TakeoutAlbumRecord } from '@archive/staging/api';
import { albumsHolding } from '@archive/media/album-members';
import { dayOfWall } from '@archive/media/album-profile';
import { NON_MEMBER_LINK_NAMES } from '@archive/media/types';
import { isLibraryPath } from '@archive/paths';
import { inboxOf, isDeferred, type TwinNode, twinsOfMany } from '@archive/staging/duplicates';
import { idsAt, nodesAt } from '@archive/staging/nodes-at';
import { stagedPlace } from '@archive/staging/paths';
import { albumRefs } from '@archive/staging/status';
import { naturalCompare } from '@archive/staging/strategy';
import { type AlbumFile, albumFilesIn, decideTakeoutAlbum, RECORD_ATTR } from '@archive/staging/takeout-albums';
import { type Command, withoutHidden } from '@ein/client';
import { basename, dirname } from '@std/path';

/** Paths one lookup of links takes. */
const PATHS_AT_ONCE = 1000;

/** Paths of an album's photos a listing names. */
const SAMPLE = 60;

/** The directory an imported album keeps its media in. */
const FILES_DIR = 'files';

/** A photo of an album that is there: every file of it in the library, and every one its user has staged. */
type FoundPhoto = { sha256: string; library: TwinNode[]; staged: TwinNode[] };

/**
 * Where the photos of the albums `records` are, for `user`, whose staging area the albums are in: for
 * each album those found, each once, and how many are nowhere. A photo is looked for by its checksum,
 * and one that is in neither the library nor the staging area by the one kept in its place, which may
 * itself have been dropped for another. Hidden media is not looked for.
 */
export const findPhotos = async (cmd: Command, user: string, records: TakeoutAlbumRecord[]): Promise<{ found: FoundPhoto[]; missing: number }[]> => {
  const access = withoutHidden(cmd.access);
  const at = new Map<string, FoundPhoto>();
  /** The first of `sha256` and those kept in its place that `isIt`. */
  const follow = (record: TakeoutAlbumRecord, sha256: string, isIt: (sha256: string) => boolean): string | undefined => {
    const passed = new Set<string>();
    for (let each: string | undefined = sha256; each !== undefined && !passed.has(each); each = record.same?.[each]) {
      if (isIt(each)) return each;
      passed.add(each);
    }
    return undefined;
  };
  const isThere = (sha256: string) => (at.get(sha256)?.library.length ?? 0) + (at.get(sha256)?.staged.length ?? 0) > 0;
  while (true) {
    const unknown = new Set(records.flatMap((record) =>
      record.photos.flatMap((sha256) => {
        const next = follow(record, sha256, (each) => isThere(each) || !at.has(each));
        return next !== undefined && !at.has(next) ? [next] : [];
      })
    ));
    if (unknown.size === 0) break;
    for (const [sha256, twins] of await twinsOfMany(cmd.sys.vfs, access, unknown)) {
      const inOrder = twins.sort((a, b) => a.path < b.path ? -1 : 1);
      at.set(sha256, { sha256, library: inOrder.filter((twin) => isLibraryPath(twin.path)), staged: inOrder.filter((twin) => inboxOf(twin.path) === user) });
    }
  }
  return records.map((record) => {
    const found = new Map<string, FoundPhoto>();
    let missing = 0;
    for (const sha256 of record.photos) {
      const there = follow(record, sha256, isThere);
      if (there === undefined) missing++;
      else found.set(there, at.get(there)!);
    }
    return { found: [...found.values()], missing };
  });
};

/** The file a found photo is shown and filed by: the first in the library, else a staged one, before a deferred copy and before one outside `folder`. */
export const fileOf = ({ library, staged }: FoundPhoto, folder: string): TwinNode => {
  const rank = (twin: TwinNode) => (isDeferred(twin.attrs) ? 2 : 0) + (dirname(twin.path) === folder ? 0 : 1);
  return library[0] ?? staged.reduce((best, twin) => rank(twin) < rank(best) ? twin : best);
};

/** How many of `found` each library album holds, by its path. */
const holdersOf = async (cmd: Command, found: FoundPhoto[]): Promise<Map<string, number>> => {
  const { vfs } = cmd.sys;
  const access = withoutHidden(cmd.access);
  const paths = found.flatMap((photo) => photo.library.map((twin) => twin.path));
  const holder = (dir: string) => basename(dir) === FILES_DIR ? dirname(dir) : dir;
  const dirs = new Set(paths.map((path) => holder(dirname(path))));
  for (let start = 0; start < paths.length; start += PATHS_AT_ONCE) {
    for (const link of await vfs.findLinks(access, paths.slice(start, start + PATHS_AT_ONCE), Number.MAX_SAFE_INTEGER)) {
      if (!NON_MEMBER_LINK_NAMES.includes(basename(link.absPath))) dirs.add(holder(dirname(link.absPath)));
    }
  }
  const nodes = await nodesAt(vfs, access, [...dirs].filter(isLibraryPath));
  const holding = await albumsHolding(cmd, paths, new Set([...nodes].filter(([, node]) => node.type === 'album').map(([path]) => path)));
  const counts = new Map<string, number>();
  for (const photo of found) {
    for (const album of new Set(photo.library.flatMap((twin) => [...holding.get(twin.path) ?? []]))) counts.set(album, (counts.get(album) ?? 0) + 1);
  }
  return counts;
};

/** The library album that holds most of `found`, the first by path of several, and how many it holds. */
export const holderOf = async (cmd: Command, found: FoundPhoto[]): Promise<{ path: string; holds: number } | undefined> => {
  const [best] = [...await holdersOf(cmd, found)].sort(([a, m], [b, n]) => n - m || (a < b ? -1 : 1));
  return best && { path: best[0], holds: best[1] };
};

/** The day a file was taken on, by its clock. */
const dayOf = (twin: TwinNode): string | undefined => dayOfWall(twin.attrs.takenAt as string | undefined);

type ListOptions = { state: 'open' | 'ignored' | 'all'; limit: number; cursor?: string };

/** Newest first, by the date Google gave the album, those without one last; then by title. */
const inListOrder = (a: AlbumFile, b: AlbumFile): number => (b.date ?? '').localeCompare(a.date ?? '') || naturalCompare(a.title, b.title) || (a.id < b.id ? -1 : 1);

/** The albums of the exports `user` has staged within `folder` that are in `state`, a page at a time (`TakeoutAlbum`). */
export const listTakeoutAlbums = async (cmd: Command, user: string, folder: string, { state, limit, cursor }: ListOptions): Promise<TakeoutAlbumPage> => {
  const { vfs } = cmd.sys;
  const all = (await albumFilesIn(vfs, cmd.access, folder, [{ ref: RECORD_ATTR, op: 'exists' }])).sort(inListOrder);
  // Found among all of them, so one decided on since still says where the page before ended.
  const last = cursor === undefined ? -1 : all.findIndex((album) => album.id === cursor);
  if (cursor !== undefined && last < 0) throw new Error(`invalid cursor '${cursor}'`);
  const wanted = all.slice(last + 1).filter(({ decision }) => state === 'all' || (state === 'open' ? !decision : decision?.ignored === true));
  const page = wanted.slice(0, limit);

  const photos = await findPhotos(cmd, user, page.map((album) => album.record!));
  const holders = await Promise.all(photos.map(({ found }) => holderOf(cmd, found)));
  const ids = await idsAt(vfs, cmd.access, holders.flatMap((holder) => holder ? [holder.path] : []));
  const refs = await albumRefs(vfs, cmd.access, [...new Set(ids.values())]);
  const albums = page.map((album, i): TakeoutAlbum => {
    const { found, missing } = photos[i];
    const files = found.map((photo) => fileOf(photo, album.folder)).sort((a, b) =>
      String(a.attrs.takenAt ?? '~').localeCompare(String(b.attrs.takenAt ?? '~')) || naturalCompare(basename(a.path), basename(b.path))
    );
    const days = files.flatMap((file) => dayOf(file) ?? []).sort();
    const library = found.filter((photo) => photo.library.length > 0).length;
    const holder = holders[i];
    const ref: StagingAlbumRef | undefined = holder && refs.get(ids.get(holder.path) ?? '');
    return {
      id: album.id,
      path: album.folder,
      category: stagedPlace(album.path)?.category ?? '',
      title: album.title,
      ...(album.description ? { description: album.description } : {}),
      photos: found.length + missing,
      staged: found.length - library,
      library,
      missing,
      ...(days.length > 0 ? { days: { from: days[0], to: days[days.length - 1] } } : {}),
      sample: files.slice(0, SAMPLE).map((file) => file.path),
      ...(holder && ref ? { in: { ...ref, holds: holder.holds } } : {}),
      ...(album.decision ? { decision: album.decision } : {}),
    };
  });
  return { albums, cursor: wanted.length > page.length ? page[page.length - 1].id : null };
};

/**
 * Note that the album of the export's folder `folderId`, in `user`'s category at `category`, is the
 * library album `into`, when nobody has decided on it and `into` holds every photo of it that is to be
 * found. Answers whether it was noted.
 */
export const settleTakeoutAlbum = async (cmd: Command, user: string, category: string, folderId: string, into: { id: string; path: string }): Promise<boolean> => {
  const { vfs } = cmd.sys;
  const [album] = await albumFilesIn(vfs, cmd.access, category, [{ ref: 'sourceId', op: 'eq', value: folderId }, { ref: RECORD_ATTR, op: 'exists' }]);
  if (!album?.record || album.decision) return false;
  const [{ found }] = await findPhotos(cmd, user, [album.record]);
  const holding = await albumsHolding(cmd, found.flatMap((photo) => photo.library.map((twin) => twin.path)), new Set([into.path]));
  if (found.length === 0 || !found.every((photo) => photo.library.some((twin) => holding.has(twin.path)))) return false;
  await decideTakeoutAlbum(vfs, cmd.access, album, { album: into.id });
  return true;
};
