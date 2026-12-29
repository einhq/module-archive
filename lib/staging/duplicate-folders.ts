/**
 * A staging inbox's exact copies by the folders they lie in: `staging duplicates --by folder`. A
 * copy has the bytes of the file it copies, so all there is to decide is where the photo is kept,
 * and thousands of photos lie in the same few folders. Every set of a class is read
 * (`exactSetsIn`), a thousand copies at a time, and told by its folders alone; `staging duplicates
 * <key>…` reads those a person looks at.
 */
import type { DuplicateAlbum, DuplicateFolder, DuplicateFolders, DuplicateFolderSet, DuplicateLibraryFolder, DuplicateNames, DuplicateWhere } from '@archive/media/api';
import { type DuplicateScope, exactSetsIn, type FoundExact, inScope, placesOf, setKey } from '@archive/staging/duplicate-read';
import { isCopyNameOf, namesDiffer } from '@archive/staging/duplicate-rules';
import type { TwinNode } from '@archive/staging/duplicates';
import { nodesAt } from '@archive/staging/nodes-at';
import { parseStagedPath } from '@archive/staging/paths';
import { isNameable } from '@archive/staging/strategy';
import type { Command } from '@ein/client';
import { basename, dirname } from '@std/path';

type InScope = (file: TwinNode) => boolean;

/** Nodes one read of the originals' albums takes. */
const ALBUM_BATCH = 1_000;

const sizeOf = (file: TwinNode): number => typeof file.attrs.size === 'number' ? file.attrs.size : 0;

/** The order rows are listed in: those with most files first, then by path. */
const byFiles = <T extends { files: number }>(pathOf: (each: T) => string) => (a: T, b: T): number => b.files - a.files || (pathOf(a) < pathOf(b) ? -1 : 1);

/** The folders `sets`' copies in scope lie in, with the album `albumOf` says each original is in; how many files each `holds` is read apart. */
export const libraryFolders = (
  sets: FoundExact[],
  within: InScope,
  albumOf: (id: string) => { path: string; name: string } | undefined,
): Omit<DuplicateLibraryFolder, 'holds'>[] => {
  const rows = new Map<string, { path: string; files: number; bytes: number; albums: Map<string, DuplicateAlbum>; keys: Set<string> }>();
  for (const set of sets) {
    const album = albumOf(set.originalId);
    for (const copy of set.copies.filter(within)) {
      const path = dirname(copy.path);
      const row = rows.get(path) ?? { path, files: 0, bytes: 0, albums: new Map(), keys: new Set() };
      rows.set(path, row);
      row.files++;
      row.bytes += sizeOf(copy);
      row.keys.add(setKey('exact', set.originalId));
      if (album) row.albums.set(album.path, { path: album.path, name: album.name, files: (row.albums.get(album.path)?.files ?? 0) + 1 });
    }
  }
  return [...rows.values()]
    .map((row) => ({ ...row, albums: [...row.albums.values()].sort(byFiles((album) => album.path)), keys: [...row.keys] }))
    .sort(byFiles((row) => row.path));
};

/** How much two photos' names differ, the more the higher. */
const NAMES_RANK: DuplicateNames[] = ['same', 'marked', 'other'];

/**
 * `sets`, whose originals are staged, by all the folders their files lie in, `named` saying which of
 * those a person or an import named.
 */
export const folderSets = (sets: FoundExact[], within: InScope, named: (folder: string) => boolean): DuplicateFolderSet[] => {
  type Held = { files: number; originals: number; marked: number; sample: string; inScope: boolean };
  type Row = { folders: Map<string, Held>; files: number; bytes: number; names: DuplicateNames; keys: string[] };
  const rows = new Map<string, Row>();
  for (const set of sets) {
    if (!set.original) continue;
    const files = [set.original, ...set.copies];
    const folders = [...new Set(files.map((file) => dirname(file.path)))].sort();
    const names = namesDiffer(files.map((file) => basename(file.path)));
    // In one folder only the names say which is kept, so those a mark tells apart stand by themselves.
    const place = `${folders.join('\n')}${folders.length === 1 && names === 'marked' ? '\n' : ''}`;
    const row: Row = rows.get(place) ?? { folders: new Map(), files: 0, bytes: 0, names, keys: [] };
    rows.set(place, row);
    row.keys.push(setKey('exact', set.originalId));
    if (NAMES_RANK.indexOf(names) > NAMES_RANK.indexOf(row.names)) row.names = names;
    const dropped = files.filter(within);
    row.files += dropped.length;
    // One of them is the one kept, unless one lies outside the folder read.
    row.bytes += sizeOf(set.original) * (dropped.length < files.length ? dropped.length : dropped.length - 1);
    for (const file of files) {
      const path = dirname(file.path);
      const name = basename(file.path);
      const held = row.folders.get(path) ?? { files: 0, originals: 0, marked: 0, sample: name, inScope: within(file) };
      row.folders.set(path, held);
      held.files++;
      if (file === set.original) held.originals++;
      if (files.some((other) => isCopyNameOf(name, basename(other.path)))) held.marked++;
    }
  }
  return [...rows.values()].map(({ folders, ...row }) => {
    const order = [...folders].map(([path, held]) => ({ path, named: named(path), ...held }))
      .sort((a, b) =>
        Number(a.inScope) - Number(b.inScope) || Number(b.named) - Number(a.named) || a.marked - b.marked || b.originals - a.originals || (a.path < b.path ? -1 : 1)
      );
    return { ...row, folders: order.map(({ path, files, sample, named, inScope }): DuplicateFolder => ({ path, files, sample, named, inScope })) };
  }).sort(byFiles((row) => row.folders.map((folder) => folder.path).join('\n')));
};

/** `staging duplicates [<scope>] --by folder`, of the class of originals that lie `where`, or of both. */
export const readDuplicateFolders = async (cmd: Command, scope: DuplicateScope, where?: DuplicateWhere): Promise<DuplicateFolders> => {
  const { vfs } = cmd.sys;
  const within: InScope = (file) => inScope(scope, file);
  const read = async (place: DuplicateWhere) => where === undefined || where === place ? await exactSetsIn(cmd, scope, place) : [];
  const [ofLibrary, ofInbox] = [await read('library'), await read('inbox')];
  const lost = [...ofLibrary, ...ofInbox].filter((set) => !set.original).reduce((sum, set) => sum + set.copies.filter(within).length, 0);

  const originals = ofLibrary.flatMap((set) => set.original ?? []);
  const albums = new Map<string, { path: string; name: string }>();
  for (let i = 0; i < originals.length; i += ALBUM_BATCH) {
    for (const [id, { album }] of await placesOf(vfs, cmd.access, originals.slice(i, i + ALBUM_BATCH))) if (album) albums.set(id, album);
  }
  const library: DuplicateLibraryFolder[] = [];
  for (const row of libraryFolders(ofLibrary.filter((set) => set.original), within, (id) => albums.get(id))) {
    const [children, folders] = await Promise.all([
      vfs.childCount(cmd.access, row.path),
      vfs.children(cmd.access, row.path, { types: ['directory'], attrs: [] }),
    ]);
    library.push({ ...row, holds: children - folders.length });
  }

  const paths = [...new Set(ofInbox.flatMap((set) => [...(set.original ? [set.original] : []), ...set.copies].map((file) => dirname(file.path))))];
  const nodes = await nodesAt(vfs, cmd.access, paths);
  const named = (path: string): boolean => {
    const title = nodes.get(path)?.attrs.title;
    const below = parseStagedPath(path)?.rest ?? '';
    return isNameable({ id: path, path, name: basename(path), depth: below ? below.split('/').length : 0, ...(typeof title === 'string' && title.trim() ? { title } : {}) });
  };
  return { scope: scope.path, library, inbox: folderSets(ofInbox, within, named), lost };
};
