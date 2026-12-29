/**
 * The Duplicates tab's rows, from `staging duplicates --by folder`: what each row says, which files
 * removing it takes with the folder its photos are kept in and those left out, and what that runs.
 * Pure, so all of it is tested without a page.
 */
import type { DuplicateAlbum, DuplicateFolder, DuplicateFolders, DuplicateFolderSet, DuplicateLibraryFolder, DuplicateSet } from '@archive/media/api';
import { countOf, formatBytes, parentPath, shq } from '@ein/ui/lib';
import type { DecisionPlan } from './duplicate-decisions.ts';
import { countWord, inWords, listOf, resolveCommands } from './duplicate-sets.ts';
import { type CategoryPlace, folderTrail } from './folders.ts';

/** A staging folder with files the library has. */
export type LibraryRow = { id: string; place: 'library'; keys: string[]; folder: DuplicateLibraryFolder };

/** Photos that lie, more than once, in the same folders of the inbox. */
export type InboxRow = { id: string; place: 'inbox'; keys: string[]; set: DuplicateFolderSet };

export type CopyRow = LibraryRow | InboxRow;

/** What is decided about a row before it is removed: the folder its photos are kept in (the first when none is named), and the photos left out, by key. */
export type RowChoice = { keepIn?: string; out: ReadonlyMap<string, DuplicateSet> };

export const NO_CHOICE: RowChoice = { out: new Map() };

/** Albums a row names; the others are counted. */
const ALBUMS_NAMED = 3;

export const copyRows = ({ library, inbox }: DuplicateFolders): { library: LibraryRow[]; inbox: InboxRow[] } => ({
  library: library.map((folder) => ({ id: `library:${folder.path}`, place: 'library', keys: folder.keys, folder })),
  inbox: inbox.map((set) => {
    const alone = set.folders.length === 1 && set.names === 'marked';
    return { id: `inbox:${set.folders.map((folder) => folder.path).sort().join('\n')}${alone ? '\nmarked' : ''}`, place: 'inbox', keys: set.keys, set };
  }),
});

/** The folder a row's photos are kept in. */
export const keptFolder = (row: InboxRow, choice: RowChoice): DuplicateFolder => row.set.folders.find((folder) => folder.path === choice.keepIn) ?? row.set.folders[0];

/** How many of a photo's files that can go lie in `folder`, or in all. */
const filesOf = (set: DuplicateSet, folder?: string): number =>
  set.staged.filter((member) => member.inScope && (folder === undefined || parentPath(member.path) === folder)).length;

/** How many files removing the row takes, the photos left out not among them. */
export const removes = (row: CopyRow, choice: RowChoice): number => {
  const out = [...choice.out.values()];
  if (row.place === 'library') return row.folder.files - out.reduce((sum, set) => sum + filesOf(set, row.folder.path), 0);
  // Of each photo one file stays, which is among those that could go unless it lies outside the category.
  const stays = keptFolder(row, choice).inScope ? 1 : 0;
  return row.set.files - row.keys.length * stays - out.reduce((sum, set) => sum + filesOf(set) - stays, 0);
};

/** Whether anything goes when the row's photos are kept in `folder`: not when all their other files lie outside the category. */
export const canKeepIn = (row: InboxRow, folder: DuplicateFolder): boolean => removes(row, { ...NO_CHOICE, keepIn: folder.path }) > 0;

/** Up to three of a row's photos, spread over it, by key: what stands for it while it is closed. */
export const peekKeys = ({ keys }: CopyRow): string[] => [...new Set([0, Math.floor(keys.length / 3), Math.floor((keys.length * 2) / 3)])].flatMap((at) => keys[at] ?? []);

/** How much of a folder is in the library: "60 of its 72 files are in the library". */
export const libraryLine = ({ folder: { files, holds } }: LibraryRow): string =>
  files < holds
    ? `${files.toLocaleString()} of its ${countOf(holds, 'file is', 'files are')} in the library`
    : files === 1
    ? 'Its one file is in the library'
    : `All ${files.toLocaleString()} files are in the library`;

/** The albums a row's originals are in: the largest few by name, and how many albums and photos in none are not said by name. */
export const libraryAlbums = ({ folder: { albums, files } }: LibraryRow): { named: DuplicateAlbum[]; rest: string | null } => {
  const named = albums.slice(0, ALBUMS_NAMED);
  const more = albums.length - named.length;
  const inNone = files - albums.reduce((sum, album) => sum + album.files, 0);
  const rest = [...(more > 0 ? [countOf(more, 'more album', 'more albums')] : []), ...(inNone > 0 && albums.length > 0 ? [`${inNone.toLocaleString()} in no album`] : [])];
  return { named, rest: rest.length > 0 ? listOf(rest) : null };
};

/** What a row of photos within the import is: "33 photos in two folders, under the same names". */
export const inboxTitle = ({ keys, set: { folders, files, names } }: InboxRow): string => {
  const photos = countOf(keys.length, 'photo', 'photos');
  if (folders.length === 1) return `${photos} ${files === keys.length * 2 ? 'twice' : 'more than once'} in one folder`;
  return `${photos} in ${inWords(folders.length)} folders${names === 'same' ? ', under the same names' : ''}`;
};

/** Which file stays of photos that lie more than once in one folder. */
export const alongsideLine = ({ set }: InboxRow): string =>
  set.names === 'marked' ? 'The ones without a mark such as (1) in the name are kept' : 'Of each, the one that arrived first is kept';

/** What becomes of a row's files in `folder`: "Kept here, so Sort can suggest the album", "33 to the trash". */
export const fateLine = (row: InboxRow, folder: DuplicateFolder, choice: RowChoice): string => {
  const kept = keptFolder(row, choice) === folder;
  const out = [...choice.out.values()];
  const here = folder.files - out.reduce((sum, set) => sum + filesOf(set, folder.path), 0);
  const go = kept ? here - (row.keys.length - out.length) : here;
  const trash = go > 0 && folder.inScope ? `${go.toLocaleString()} ${kept ? 'more ' : ''}to the trash` : null;
  if (!kept) return trash ?? 'Stays, in another category';
  return [folder.inScope ? `Kept here${folder.named ? ', so Sort can suggest the album' : ''}` : 'Kept here, in another category', ...(trash ? [trash] : [])].join(', ');
};

/** What a row's files are called in `folder`, where they are not called the same in all: "named like IMG_0674.JPG". */
export const namedLike = ({ set }: InboxRow, folder: DuplicateFolder): string | undefined => set.names === 'same' ? undefined : `named like ${folder.sample}`;

/** The folders whose files go, when the photos are kept in `kept`; undefined when some of `kept`'s own go too. */
const othersOf = (row: InboxRow, kept: DuplicateFolder): DuplicateFolder[] | undefined =>
  kept.inScope && kept.files > row.keys.length ? undefined : row.set.folders.filter((folder) => folder !== kept && folder.inScope);

/** The files a row's removal takes, and from where, to follow "Remove" or "Removing". */
const takes = (category: CategoryPlace, row: CopyRow, choice: RowChoice): string => {
  const files = removes(row, choice);
  const count = files.toLocaleString();
  if (row.place === 'library') return count;
  if (row.set.folders.length === 1) return row.set.names === 'marked' ? (files === 1 ? 'the marked copy' : `the ${count} marked copies`) : count;
  const others = othersOf(row, keptFolder(row, choice));
  if (!others) return count;
  return others.length === 1 ? `${count} from ${folderTrail(category, others[0].path).name}` : `${count} from the other ${inWords(others.length)}`;
};

/** What the row's button says it does: "Remove 33 from Photos from 2019". */
export const removeLabel = (category: CategoryPlace, row: CopyRow, choice: RowChoice): string => `Remove ${takes(category, row, choice)}`;

/** The removal of a row: its commands, and what is said while it runs and once it is done. */
export const removePlan = (category: CategoryPlace, row: CopyRow, choice: RowChoice): DecisionPlan => {
  const keys = row.keys.filter((key) => !choice.out.has(key));
  const from = row.place === 'library' ? row.folder.path : keptFolder(row, choice).path;
  const where = row.place === 'library' || row.set.folders.length === 1 ? ` from ${folderTrail(category, from).name}` : `, kept in ${folderTrail(category, from).name}`;
  const out = choice.out.size === 0 ? '' : `. ${countOf(choice.out.size, 'photo left out stays', 'photos left out stay')}`;
  return {
    id: row.id,
    kind: 'exact',
    doing: `Removing ${takes(category, row, choice)}${row.place === 'library' ? where : ''}`,
    done: (files) => `${countWord('exact', files)} removed${where}${out}`,
    calls: resolveCommands(category.path, keys, `${row.place === 'library' ? '--from' : '--keep-in'} ${shq(from)}`),
    files: removes(row, choice),
  };
};

/** The copies the tab still lists, and the bytes they take up: a row's all, or once it is decided those left out. */
export const copiesLeft = (rows: readonly { row: CopyRow; choice: RowChoice; decided: boolean }[]): { files: number; bytes: number } => {
  let files = 0;
  let bytes = 0;
  for (const { row, choice, decided } of rows) {
    const all = removes(row, { ...choice, out: NO_CHOICE.out });
    if (!decided) {
      files += all;
      bytes += row.place === 'library' ? row.folder.bytes : row.set.bytes;
    } else {
      files += all - removes(row, choice);
      bytes += [...choice.out.values()].reduce((sum, set) => sum + set.reclaimableBytes, 0);
    }
  }
  return { files, bytes };
};

/** What the copies are and that nothing is lost with them, after "202 copies": "take up 39.6 MB. Each is …". */
export const copiesLine = ({ files, bytes }: { files: number; bytes: number }): string =>
  files === 1
    ? `takes up ${formatBytes(bytes)}. It is byte for byte the file that is kept, so removing it loses nothing.`
    : `take up ${formatBytes(bytes)}. Each is byte for byte the file that is kept, so removing them loses nothing.`;

/** What a photo of an opened row is, for its tile: its names, and the album its original is in. */
export const photoTitle = (set: DuplicateSet): string => {
  const names = [...new Set([...set.existing, ...set.staged].map((member) => member.name))];
  const album = set.existing[0]?.album?.name;
  return `${names[0]}${names.length > 1 ? `, also named ${listOf(names.slice(1))}` : ''}${album ? `, in ${album}` : ''}`;
};
