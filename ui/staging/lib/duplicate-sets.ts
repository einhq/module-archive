/**
 * What staging's pages say about duplicate sets and the commands they run, as text and command
 * lines: a set's words, tile badges and a suggested group's copies. The rows of the Duplicates tab
 * are `copy-rows.ts`', the groups and cards of the Look-alikes tab `versions.ts`'. Pure, so all of
 * it is tested without a page.
 */
import type { DuplicateKind, DuplicateMember, DuplicateSet, DuplicateSkip, MergeField } from '@archive/media/api';
import { parseStagedPath } from '@archive/staging/paths';
import { shq } from '@ein/ui/lib';

/** Sets one `staging dedupe` is given: well under what it takes, so that how far a long removal has come is seen. */
const CALL_SETS = 250;

/** Journal entries one `staging undo` takes at most. */
const UNDO_MAX = 20;

/** Staged files, or sets by key, one `staging duplicates` takes at most. */
export const FILE_SETS_READ = 200;

/** Why a set was left as it is. */
const SKIP_WORDS: Record<DuplicateSkip, string> = {
  changed: 'it changed in the meantime',
  'keep-gone': 'the photo it is a copy of is gone or changed',
  'keep-not-writable': 'you may not change the photo kept, which would gain from it',
  'needs-review': 'it is for you to look at',
  'not-in-folder': 'it no longer has a file in that folder',
  'library-stays': 'the library’s photo always stays',
};

export const skipWords = (reason: DuplicateSkip): string => SKIP_WORDS[reason];

const FIELD_WORDS: Record<MergeField, string> = {
  description: 'description',
  time: 'time',
  place: 'place',
  camera: 'camera',
  labels: 'labels',
  photographer: 'photographer',
  star: 'star',
  language: 'text language',
  sidecar: 'sidecar',
  versions: 'RAW files',
  faces: 'people',
  people: 'people',
  comments: 'comments',
  albums: 'albums',
};

const NUMBERS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];

/** A count in a sentence: `two`, `ten`, `11`. */
export const inWords = (count: number): string => NUMBERS[count] ?? count.toLocaleString();

/** `a`, `a and b`, `a, b and c`. */
export const listOf = (words: readonly string[]): string => words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;

/** `n copies`, or `n look-alikes`: only files with the same bytes are called copies. */
export const countWord = (kind: DuplicateKind, count: number): string =>
  `${count.toLocaleString()} ${kind === 'near' ? (count === 1 ? 'look-alike' : 'look-alikes') : count === 1 ? 'copy' : 'copies'}`;

/** What the kept file gains from the files dropped, in words: `description and labels`; null when nothing. */
export const gainWords = (fields: readonly MergeField[]): string | null => {
  const words = [...new Set(fields.map((field) => FIELD_WORDS[field]))];
  return words.length === 0 ? null : listOf(words);
};

/** `keys` in runs of at most `size`. */
export const inRuns = (keys: readonly string[], size: number): string[][] =>
  Array.from({ length: Math.ceil(keys.length / size) }, (_, i) => keys.slice(i * size, (i + 1) * size));

/** Resolve the sets `keys`, dropping their files in `scope`, a bounded number a call; `flags` say which file of each is kept, or which go. */
export const resolveCommands = (scope: string, keys: readonly string[], flags = ''): string[] =>
  inRuns(keys, CALL_SETS).map((run) => `staging dedupe ${shq(scope)} ${run.map(shq).join(' ')}${flags ? ` ${flags}` : ''}`);

/**
 * Keep every file of a set of look-alikes: no two of them are the same picture. Null for a set with
 * no two files to keep apart.
 */
export const separateCommand = (set: DuplicateSet): string | null => {
  const paths = [...set.staged, ...set.existing].map((member) => member.path);
  return paths.length > 1 ? `staging separate --mutual ${paths.map(shq).join(' ')}` : null;
};

/**
 * Whether keeping `keep` drops the member `id` of `set`: a staged file, and of look-alikes one alike to
 * the file kept.
 */
export const dropsMember = (set: DuplicateSet, keep: string, id: string): boolean => {
  const member = set.staged.find((each) => each.id === id);
  return member !== undefined && id !== keep && (member.alike === undefined || member.alike.includes(keep));
};

/** Every set of a suggested group's members, or of staged files (at most `FILE_SETS_READ`). */
export const setsCommand = (...paths: string[]): string => `staging duplicates ${paths.map(shq).join(' ')}`;

/** The sets `keys` (at most `FILE_SETS_READ`) of the category at `scope`. */
export const namedSetsCommand = (scope: string, keys: readonly string[]): string => `staging duplicates ${shq(scope)} ${keys.map(shq).join(' ')}`;

/**
 * A list after it was read again, so that nothing on screen moves: each of `held` where it was, as it
 * is `read` now, one that is gone only while it `stays`, and what is new after them.
 */
export const mergeRead = <T>(held: readonly T[], read: readonly T[], idOf: (each: T) => string, stays: (each: T) => boolean): T[] => {
  const now = new Map(read.map((each) => [idOf(each), each]));
  const had = new Set(held.map(idOf));
  return [...held.flatMap((each) => now.get(idOf(each)) ?? (stays(each) ? [each] : [])), ...read.filter((each) => !had.has(idOf(each)))];
};

/**
 * Where a set's file lies, in words: the library album holding it, or its folder in staging
 * ("Staged in phone/2024-06"); its full path says the rest.
 */
export const memberWhere = (member: DuplicateMember): string => {
  if (member.place === 'library') return member.album ? `In the album ${member.album.name}` : 'In the library';
  const parsed = parseStagedPath(member.path);
  if (parsed?.category === undefined) return 'Staged';
  const slash = parsed.rest.lastIndexOf('/');
  return `Staged in ${slash < 0 ? parsed.category : `${parsed.category}/${parsed.rest.slice(0, slash)}`}`;
};

/**
 * The paths resolving `set` keeping `keep` drops in the category at `category`, each staged file
 * with its byte copies: the set's own `discard` when `keep` is its kept file, else what keeping
 * `keep` drops.
 */
export const droppedPaths = (set: DuplicateSet, keep: string, category: string): string[] => {
  const ids = new Set(keep === set.keep ? set.discard : set.staged.map((member) => member.id).filter((id) => dropsMember(set, keep, id)));
  return set.staged
    .filter((member) => ids.has(member.id))
    .flatMap((member) => [member.path, ...member.copies.map((copy) => copy.path)])
    .filter((path) => path.startsWith(`${category}/`));
};

/**
 * What a suggested group's sets say of keeping the library's copies: the sets of exact copies of
 * library photos that resolve unasked, with how many of the group's pictures (`members`, by id) they drop — what
 * "Keep the library copies" does.
 */
export const groupDuplicates = (sets: readonly DuplicateSet[], members: ReadonlySet<string>): { library: { keys: string[]; files: number } } => {
  const keys: string[] = [];
  let files = 0;
  for (const set of sets) {
    const dropped = set.discard.filter((id) => members.has(id)).length;
    if (set.kind === 'exact' && set.where === 'library' && set.bulk && dropped > 0) {
      keys.push(set.key);
      files += dropped;
    }
  }
  return { library: { keys, files } };
};

/** A tile's duplicate mark: how many files hold its bytes, itself included, and whether one of them is in the library. */
export type TileBadge = { files: number; library: boolean };

/**
 * What staged files' sets say of their tiles, by path: each staged file of a set of exact copies —
 * the one kept or a copy — is marked with how many files the set holds, and its set. Look-alikes
 * are not duplicates and mark nothing.
 */
export const fileDuplicates = (sets: readonly DuplicateSet[], paths: ReadonlySet<string>): {
  badges: Map<string, TileBadge>;
  setOf: Map<string, DuplicateSet>;
} => {
  const badges = new Map<string, TileBadge>();
  const setOf = new Map<string, DuplicateSet>();
  for (const set of sets) {
    if (set.kind !== 'exact') continue;
    const badge = { files: set.existing.length + set.staged.length, library: set.existing.length > 0 };
    for (const member of set.staged) {
      if (!paths.has(member.path) || badges.has(member.path)) continue;
      badges.set(member.path, badge);
      setOf.set(member.path, set);
    }
  }
  return { badges, setOf };
};

/** The `staging undo` lines that undo `ids`, newest first, as many entries as one takes each. */
export const undoCommands = (ids: readonly string[]): string[] => inRuns([...ids].reverse(), UNDO_MAX).map((run) => `staging undo ${run.map(shq).join(' ')}`);
