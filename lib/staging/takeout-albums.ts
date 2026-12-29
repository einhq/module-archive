/**
 * The albums of a Google Photos export (Takeout), and which photos each holds.
 *
 * A Takeout puts a photo that is in an album in the folder of its year and in the album's, so an
 * import finds it twice, and an album's folder is mostly empty once the copies are cleaned up. So the
 * album's `metadata.json`, which stays in its folder, lists its photos by checksum
 * (`TakeoutAlbumRecord`): those seen in the folder, and in the same folder of another part of the
 * export, whenever sidecars are paired (`recordTakeoutAlbums`). None is ever taken off the list. A photo
 * dropped as a look-alike of another is noted with the one kept (`replaceInTakeoutAlbums`).
 *
 * Where the photos are is looked up when it is asked for (`@archive/staging/takeout-photos`). What a
 * person decided on an album lies beside its list (`TakeoutAlbumDecision`): the library album it became,
 * or that it is ignored. Making the library album is `@archive/staging/takeout-file`'s.
 */
import type { TakeoutAlbumDecision, TakeoutAlbumRecord } from '@archive/staging/api';
import type { MediaSidecar } from '@archive/media/api';
import { isIndexableMedia } from '@archive/media/event-rules';
import { idsAt } from '@archive/staging/nodes-at';
import { stagedPlace, stagingRoots } from '@archive/staging/paths';
import { isMachineName } from '@archive/staging/strategy';
import type { Command } from '@ein/client';
import { basename, dirname } from '@std/path';

type Vfs = Command['sys']['vfs'];
type Access = Command['access'];

export const RECORD_ATTR = 'takeoutAlbum';
export const DECISION_ATTR = 'takeoutAlbumDecision';

/** Rows and folder entries read per page. */
const PAGE = 1000;

/** Times a list is written again when another write came between. */
const TRIES = 5;

/** The album file of an export's folder, as read. */
export type AlbumFile = {
  id: string;
  path: string;
  /** The folder it describes, which it lies in. */
  folder: string;
  title: string;
  description?: string;
  date?: string;
  record?: TakeoutAlbumRecord;
  decision?: TakeoutAlbumDecision;
};

/** The album files within `folder`, by path, the first of each folder; `where` narrows them. */
export const albumFilesIn = async (vfs: Vfs, access: Access, folder: string, where: Parameters<Vfs['query']>[1]['where'] = []): Promise<AlbumFile[]> => {
  const found: AlbumFile[] = [];
  let after: { value: string | null; id: string } | undefined;
  while (true) {
    const page = await vfs.query(access, {
      within: folder,
      types: ['file'],
      where: [{ ref: { path: ['sidecar', 'kind'] }, op: 'eq', value: 'takeout-album' }, ...where],
      ...(after ? { after } : {}),
      limit: PAGE,
    });
    for (const row of page) {
      const attrs = row.node.attrs as { sidecar: MediaSidecar; [RECORD_ATTR]?: TakeoutAlbumRecord; [DECISION_ATTR]?: TakeoutAlbumDecision };
      if (attrs.sidecar.kind !== 'takeout-album') continue;
      const { title, description, date } = attrs.sidecar;
      found.push({
        id: row.id,
        path: row.absPath,
        folder: dirname(row.absPath),
        title,
        ...(description ? { description } : {}),
        ...(date ? { date } : {}),
        ...(attrs[RECORD_ATTR] ? { record: attrs[RECORD_ATTR] } : {}),
        ...(attrs[DECISION_ATTR] ? { decision: attrs[DECISION_ATTR] } : {}),
      });
    }
    if (page.length < PAGE) break;
    after = { value: null, id: page[page.length - 1].id };
  }
  const first = new Map<string, AlbumFile>();
  for (const album of found.sort((a, b) => a.path < b.path ? -1 : 1)) if (!first.has(album.folder)) first.set(album.folder, album);
  return [...first.values()];
};

/** The album of the export's folder `path`, named by the folder or by its `metadata.json`, in a staging area. Throws when there is none. */
export const takeoutAlbumAt = async (vfs: Vfs, access: Access, path: string): Promise<AlbumFile & { user: string; category: string }> => {
  const node = await vfs.get(access, path);
  const folder = node.type === 'file' ? dirname(path) : path;
  const place = stagedPlace(folder);
  const album = place && (await albumFilesIn(vfs, access, folder, [{ ref: RECORD_ATTR, op: 'exists' }])).find((each) => each.folder === folder);
  if (!place || !album) throw new Error(`${path}: not an album of a Google Photos export in staging`);
  return { ...album, ...place };
};

/** Change the list of `album` to what `next` makes of it, read again when it was written meanwhile. Answers whether it changed. */
const changeRecord = async (vfs: Vfs, access: Access, album: AlbumFile, next: (record: TakeoutAlbumRecord) => TakeoutAlbumRecord | undefined): Promise<boolean> => {
  let before = album.record;
  for (let left = TRIES;; left--) {
    const after = next(before ?? { photos: [] });
    if (!after) return false;
    let isStale = false;
    const [outcome] = await vfs.updateEach(access, [{
      ref: album.path,
      follow: false,
      attrs: { [RECORD_ATTR]: after },
      guard: (node) => {
        if (node.id !== album.id) throw new Error(`something else is at ${album.path} now`);
        isStale = JSON.stringify(node.attrs[RECORD_ATTR]) !== JSON.stringify(before);
        if (isStale) throw new Error(`${album.path} keeps being changed`);
      },
    }]);
    if (outcome.status === 'fulfilled') return true;
    if (!isStale || left <= 1) throw outcome.reason;
    before = (await vfs.get<{ [RECORD_ATTR]?: TakeoutAlbumRecord }>(access, album.path, { follow: false })).attrs[RECORD_ATTR];
  }
};

/** Write what a person decided on `album`, or that nobody has (`null`). */
export const decideTakeoutAlbum = async (vfs: Vfs, access: Access, album: AlbumFile, decision: Omit<TakeoutAlbumDecision, 'at'> | null): Promise<void> => {
  await vfs.update(access, album.path, { follow: false, attrs: { [DECISION_ATTR]: decision && { at: new Date().toISOString(), ...decision } } });
};

// ── which photos an album holds ─────────────────────────────────────────────

/** The checksums of the photos directly in `folder`. */
const checksumsIn = async (vfs: Vfs, access: Access, folder: string): Promise<string[]> => {
  const found: string[] = [];
  let after: string | undefined;
  while (true) {
    const page = await vfs.children(access, folder, {
      types: ['file'],
      attrs: ['sha256', 'mimetype', 'size', 'sourceId'],
      page: { limit: PAGE, ...(after !== undefined ? { after } : {}) },
    });
    for (const { node } of page) if (typeof node.attrs.sha256 === 'string' && isIndexableMedia(node)) found.push(node.attrs.sha256);
    if (page.length < PAGE) return found;
    after = page[page.length - 1].name;
  }
};

/** A folder of an export taken apart: where the export was unpacked, and the folder's own path from its `Takeout` on; undefined for one in no export. */
const inExport = (folder: string): { root: string; own: string } | undefined => {
  const names = folder.split('/');
  const at = names.findLastIndex((name) => /^takeout$/i.test(name));
  return at < 0 || at === names.length - 1 ? undefined : { root: names.slice(0, at).join('/'), own: names.slice(at).join('/') };
};

/** The folders directly in `folder`; none when it is not there. */
const foldersIn = async (vfs: Vfs, access: Access, folder: string): Promise<string[]> =>
  (await vfs.children(access, folder, { types: ['directory'], attrs: [] }).catch(() => [])).map((entry) => `${folder}/${entry.name}`);

/**
 * For each of `albums`, all those within `category`, the folders its photos lie in: its own, and the
 * folder of the same path in each other part of the export unpacked in the category, unless that has
 * an album file of its own.
 */
const foldersOf = async (vfs: Vfs, access: Access, category: string, albums: AlbumFile[]): Promise<Map<string, string[]>> => {
  const own = new Set(albums.map((album) => album.folder));
  const exports = new Map(albums.flatMap((album) => {
    const at = inExport(album.folder);
    return at ? [[album.folder, at]] : [];
  }));
  const roots = new Set([category]);
  for (const holder of new Set([category, ...[...exports.values()].map(({ root }) => dirname(root))])) {
    if (holder === category || holder.startsWith(`${category}/`)) { for (const folder of await foldersIn(vfs, access, holder)) roots.add(folder); }
  }
  const paths = [...new Set([...exports.values()].map((at) => at.own))].flatMap((path) => [...roots].map((root) => `${root}/${path}`)).filter((path) => !own.has(path));
  const there = await idsAt(vfs, access, paths);
  return new Map(albums.map((album) => {
    const at = exports.get(album.folder);
    return [album.folder, [album.folder, ...(at ? [...roots].map((root) => `${root}/${at.own}`).filter((path) => there.has(path)) : [])]];
  }));
};

/** What recording an area's albums did, or without writing would do. */
type Recorded = { checked: number; changed: number; photos: number; failed: { path: string; error: string }[] };

type RecordOptions = {
  /** Only the albums with a folder within this one. */
  within?: string;
  /** What else is known to have lain in each of the albums' folders, and what was kept in place of what was dropped; asked once, for all of them. */
  more?: (folders: ReadonlySet<string>) => Promise<ReadonlyMap<string, TakeoutAlbumRecord>>;
  dryRun?: boolean;
};

/**
 * List on each album within the category at `category` the photos that lie in its folders now, beside
 * those it lists already. A folder of a year has an album file too, and one named by the export or a
 * camera (`isMachineName`) is no album.
 */
export const recordTakeoutAlbums = async (vfs: Vfs, access: Access, category: string, options: RecordOptions = {}): Promise<Recorded> => {
  const result: Recorded = { checked: 0, changed: 0, photos: 0, failed: [] };
  const albums = await albumFilesIn(vfs, access, category);
  if (albums.length === 0) return result;
  const folders = await foldersOf(vfs, access, category, albums);
  const { within } = options;
  const more = await options.more?.(new Set([...folders.values()].flat()));
  for (const album of albums) {
    const own = folders.get(album.folder)!;
    if (isMachineName(basename(album.folder)) || (within !== undefined && !own.some((folder) => folder === within || folder.startsWith(`${within}/`)))) continue;
    result.checked++;
    try {
      const seen = new Set<string>();
      const replaced: Record<string, string> = {};
      for (const folder of own) {
        const known = more?.get(folder);
        for (const sha256 of [...await checksumsIn(vfs, access, folder), ...known?.photos ?? []]) seen.add(sha256);
        Object.assign(replaced, known?.same);
      }
      let added = 0;
      const next = (record: TakeoutAlbumRecord): TakeoutAlbumRecord | undefined => {
        const listed = new Set(record.photos);
        const fresh = [...seen].filter((sha256) => !listed.has(sha256));
        const same = Object.entries(replaced).filter(([dropped]) => record.same?.[dropped] === undefined);
        added = fresh.length;
        if (fresh.length + same.length === 0) return undefined;
        const kept = { ...record.same, ...Object.fromEntries(same) };
        return { photos: [...record.photos, ...fresh], ...(Object.keys(kept).length > 0 ? { same: kept } : {}) };
      };
      const changed = options.dryRun ? next(album.record ?? { photos: [] }) !== undefined : await changeRecord(vfs, access, album, next);
      if (changed) result.changed++;
      result.photos += added;
    } catch (error) {
      result.failed.push({ path: album.folder, error: error instanceof Error ? error.message : String(error) });
    }
  }
  return result;
};

/**
 * Have the albums of the exports staged by `user` find what was kept in place of each photo dropped:
 * `kept` says by a dropped photo's checksum that of the one kept. It is no part of a decision, since a
 * photo that comes back is found by its own checksum before that of the one kept.
 */
export const replaceInTakeoutAlbums = async (cmd: Command, user: string, kept: ReadonlyMap<string, string>): Promise<void> => {
  const { vfs } = cmd.sys;
  const { decision: _, ...access } = cmd.access;
  for (const album of await albumFilesIn(vfs, access, stagingRoots(user).filesPath, [{ ref: RECORD_ATTR, op: 'exists' }])) {
    await changeRecord(vfs, access, album, (record) => {
      const known = new Set([...record.photos, ...Object.values(record.same ?? {})]);
      const replaced = [...kept].filter(([dropped, by]) => dropped !== by && known.has(dropped) && record.same?.[dropped] !== by);
      return replaced.length > 0 ? { ...record, same: { ...record.same, ...Object.fromEntries(replaced) } } : undefined;
    });
  }
};
