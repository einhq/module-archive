/**
 * Resolving a staging inbox's duplicate sets: `staging dedupe`. Each set's copies are merged into
 * the file it keeps — filled in, never overwritten (`@archive/media/merge-duplicates`) — and then
 * discarded, so nothing a person said about a copy lives only in the trash.
 *
 * One call is one decision: one journal entry (`dedupe`, which `staging undo` takes) and one trash
 * batch, however many sets it resolves, up to `DEDUPE_SETS_MAX` sets and `DEDUPE_FILES_MAX`
 * copies. Every set is read again when the call runs (`@archive/staging/duplicate-read`), so what
 * is resolved is what is there now: a set whose kept file is gone, other bytes now, or would be
 * filled in without the caller's write is left alone and said. The files dropped are those in the
 * call's folder, which lies in one category, as a decision does, or among a suggested group's
 * members. A set of look-alikes is resolved when a person names it; `--apply` takes only those the
 * rules say are safe unasked (`bulk`).
 */
import type { DuplicateCounts, DuplicateKind, DuplicateResolveResult, DuplicateSet, DuplicateSkip, DuplicateWhere } from '@archive/media/api';
import { fillKept, type MergedSet, planMerge } from '@archive/media/merge-duplicates';
import { CATEGORY_ATTR, parseCategorySettings } from '@archive/staging/category';
import { type ChooseKept, countDuplicates, type DuplicateScope, duplicateScope, groupScope, readKeyedSets, type ReadSet, readSets } from '@archive/staging/duplicate-read';
import { isCopyNameOf } from '@archive/staging/duplicate-rules';
import { discardStagedMany } from '@archive/staging/file';
import { categoryPath, parseStagedPath } from '@archive/staging/paths';
import type { Command } from '@ein/client';
import { basename, dirname } from '@std/path';
import { monotonicUlid } from '@std/ulid';

/** Sets one call resolves at most, and copies it drops at most. */
export const DEDUPE_SETS_MAX = 500;
export const DEDUPE_FILES_MAX = 2_000;

/** Sets one `--apply` call looks at, resolved or left alone, before it hands back a cursor. */
const EXAMINED_MAX = 2_000;

/** A scope `staging dedupe` works in: a category of the inbox, a folder in one, or a suggested group. */
type DedupeScope = DuplicateScope & { category: string };

/** `path` as the scope of a dedupe in `user`'s inbox. Throws for one that is not in one category. */
export const dedupeScope = (user: string, path: string): DedupeScope => {
  const scope = duplicateScope(user, path);
  const category = parseStagedPath(scope.path)?.category;
  if (scope.whole || category === undefined) throw new Error('staging dedupe works in one category: name it, or a folder in it');
  return { ...scope, category };
};

/** The suggested group `path` of `user`'s as the scope of a dedupe: its members, in its category. */
export const dedupeGroupScope = async (cmd: Command, user: string, path: string): Promise<DedupeScope> => {
  const scope = await groupScope(cmd, user, path);
  return { ...scope, category: parseStagedPath(scope.path)!.category! };
};

/** What the files `sets` drop are called: copies only when every one has the bytes of the file kept. */
const DROPPED_WORDS = {
  exact: { from: 'Duplicates', one: 'copy', many: 'copies' },
  near: { from: 'Look-alikes', one: 'look-alike', many: 'look-alikes' },
  both: { from: 'Duplicates and look-alikes', one: 'file', many: 'files' },
};
const droppedWords = (sets: DuplicateSet[]): { from: string; count: (files: number) => string } => {
  const kinds = new Set(sets.map((set) => set.kind));
  const words = DROPPED_WORDS[kinds.size > 1 ? 'both' : sets[0].kind];
  return { from: words.from, count: (files) => `${files.toLocaleString('en')} ${files === 1 ? words.one : words.many}` };
};

/** The path of the member `id` of `set`, or of a byte copy that goes with one. */
const pathIn = (set: DuplicateSet, id: string): string => {
  const members = [...set.staged, ...set.existing];
  const path = members.find((each) => each.id === id)?.path ?? members.flatMap((each) => each.copies).find((copy) => copy.id === id)?.path;
  if (path === undefined) throw new Error(`${set.key}: ${id} is not in it`);
  return path;
};

/** What resolving some sets did, before the paging part of the answer. */
type Resolved = Pick<DuplicateResolveResult, 'resolved' | 'discarded' | 'journal' | 'batch' | 'merged'>;

/**
 * Resolve `sets`, all resolvable, as one decision: plan every merge from the files as the sets were
 * read (refusing the whole call before anything changes when one cannot be made), then one journal
 * entry and one batch that first fill the kept files in and then discard the copies. The entry says
 * which folder they were kept in or dropped from, where one was named. A dry run plans only.
 */
const resolveSets = async (
  cmd: Command,
  scope: DedupeScope,
  reads: ReadSet[],
  dryRun: boolean,
  { keepIn, from, told }: Pick<DedupeOptions, 'keepIn' | 'from' | 'told'> = {},
): Promise<Resolved> => {
  const sets = reads.map((read) => read.set);
  const pairs = sets.map((set) => ({ keep: pathIn(set, set.keep), drops: set.discard.map((id) => pathIn(set, id)) }));
  const drops = pairs.flatMap((pair) => pair.drops);
  if (sets.length === 0) return { resolved: 0, discarded: 0, journal: null, batch: null, merged: [] };
  const known = new Map(reads.flatMap((read) => read.members.map((member) => [member.path, member] as const)));
  const plan = await planMerge(cmd, pairs, known);
  if (dryRun) {
    return { resolved: sets.length, discarded: drops.length, journal: null, batch: null, merged: plan.sets.map((set) => ({ keep: set.keep.path, fields: set.merged })) };
  }

  const files = categoryPath(scope.user, scope.category);
  const category = await cmd.sys.vfs.get<Record<string, unknown>>(cmd.access, files);
  const label = parseCategorySettings(category.attrs[CATEGORY_ATTR], scope.category).label;
  const folderName = (path: string) => path === files ? label : basename(path);
  const words = droppedWords(sets);
  let merged: MergedSet[] = [];
  const deciding = cmd.forDecision(monotonicUlid());
  const discarded = await discardStagedMany(deciding, scope.user, scope.category, drops, {
    label: told?.label ?? `${words.from} from ${label}: ${words.count(drops.length)}`,
    action: 'dedupe',
    summary: (count) => {
      if (told) return told.summary(count);
      if (keepIn !== undefined) return `${words.count(count)} removed, kept in ${folderName(keepIn)}`;
      if (from !== undefined) return `${words.count(count)} removed from ${folderName(from)}`;
      return `${words.count(count)} of ${sets.length.toLocaleString('en')} ${sets.length === 1 ? 'photo' : 'photos'} removed`;
    },
    before: async () => {
      merged = await fillKept(deciding, plan);
    },
  });
  if (discarded.failed.length > 0) {
    const [first] = discarded.failed;
    throw new Error(
      `${discarded.failed.length} of ${drops.length} files did not go to the trash, the first ${first.path}: ${first.error}; journal entry ${discarded.journal} undoes the rest`,
    );
  }
  return { resolved: sets.length, discarded: drops.length, journal: discarded.journal, batch: discarded.batches[0] ?? null, merged };
};

/**
 * The file of a set to keep in `folder`, among those that lie directly in it: one whose name is not
 * another's of the set with a copy's mark, else any; the original before a copy.
 */
const keptIn = (folder: string): ChooseKept => (files) => {
  const there = files.filter((file) => dirname(file.path) === folder);
  return (there.find((file) => !files.some((other) => isCopyNameOf(basename(file.path), basename(other.path)))) ?? there[0])?.id;
};

/** What `dedupeKeys` keeps and drops: at most one of `keep` and `keepIn`, both by default as the rules say. */
type DedupeOptions = {
  /** Keep this file, by id, of the one set named: a staged one, or of look-alikes one in the library too. */
  keep?: string;
  /** Of each set, which is of exact copies, keep the file that lies directly in this folder. */
  keepIn?: string;
  /** Drop only files that lie directly in this folder. */
  from?: string;
  /** What the trash batch and the journal entry say, instead of the words for a person's own decision. */
  told?: { label: string; summary: (files: number) => string };
  dryRun?: boolean;
};

/**
 * `staging dedupe <key>…`: the sets `keys` name, read now, resolved as one decision, keeping and
 * dropping what `options` say. A set that changed since — nothing left to drop in the folder, its
 * kept file gone — or that cannot be resolved as asked, is left alone and said; a set of
 * look-alikes that `--apply` would leave for a person is resolved, as one names it.
 */
export const dedupeKeys = async (cmd: Command, scope: DedupeScope, keys: string[], options: DedupeOptions = {}): Promise<DuplicateResolveResult> => {
  const { keep, keepIn, from } = options;
  const unique = [...new Set(keys)];
  if (unique.length > DEDUPE_SETS_MAX) throw new Error(`staging dedupe takes at most ${DEDUPE_SETS_MAX} sets`);
  if (keep !== undefined && keepIn !== undefined) throw new Error('--keep and --keep-in go one at a time');
  if (keep !== undefined && unique.length !== 1) throw new Error('--keep is for one set');
  if (keepIn !== undefined && unique.some((key) => !key.startsWith('exact:'))) throw new Error('--keep-in is for sets of copies (exact:<id>)');
  if (from !== undefined && from !== scope.path && !from.startsWith(`${scope.path}/`)) throw new Error(`--from is a folder in ${scope.path}`);
  const choose: ChooseKept | undefined = keep !== undefined ? () => keep : keepIn !== undefined ? keptIn(keepIn) : undefined;
  const read = await readKeyedSets(cmd, { ...scope, ...(from !== undefined ? { only: from } : {}) }, unique, choose);
  const taken: ReadSet[] = [];
  const skipped: DuplicateResolveResult['skipped'] = [];
  for (const key of unique) {
    const found = read.get(key);
    const set = found?.set;
    if (keep !== undefined && set && set.keep !== keep) throw new Error(`${keep} is not a file of ${key} that can be kept`);
    const reason: DuplicateSkip | undefined = !found || !set
      ? 'changed'
      : keepIn !== undefined && !set.staged.some((member) => member.id === set.keep && dirname(member.path) === keepIn)
      ? 'not-in-folder'
      : set.discard.length === 0
      ? (choose && set.existing.length > 0 ? 'library-stays' : 'changed')
      : set.blocked !== 'needs-review'
      ? set.blocked
      : undefined;
    if (reason) skipped.push({ key, reason });
    else taken.push(found!);
  }
  if (taken.reduce((sum, { set }) => sum + set.discard.length, 0) > DEDUPE_FILES_MAX) throw new Error(`staging dedupe drops at most ${DEDUPE_FILES_MAX} files a call`);
  const resolved = await resolveSets(cmd, scope, taken, options.dryRun === true, options);
  return { ok: true, dryRun: options.dryRun === true, ...resolved, skipped, cursor: null, more: false, remaining: null };
};

/** The files counted in the classes `kind` and `where` leave. */
const remainingOf = (counts: DuplicateCounts, kind?: DuplicateKind, where?: DuplicateWhere): number => {
  const kinds: DuplicateKind[] = kind ? [kind] : ['exact', 'near'];
  const wheres: DuplicateWhere[] = where ? [where] : ['library', 'inbox'];
  return kinds.reduce((sum, each) => sum + wheres.reduce((part, place) => part + counts[each][place], 0), 0);
};

/**
 * `staging dedupe <scope> --apply`: the scope's sets that resolve unasked (`bulk`), of the classes
 * `kind` and `where` leave, from `cursor` on, resolved as one decision, up to `DEDUPE_SETS_MAX`
 * sets and `limit` files. The sets left alone are said, and passed: `cursor` goes on after the
 * last set looked at, and `more` says there is more to look at; the caller calls again until it
 * is false. `remaining` counts the files of those classes still found.
 */
export const dedupeApply = async (
  cmd: Command,
  scope: DedupeScope,
  options: { kind?: DuplicateKind; where?: DuplicateWhere; limit?: number; cursor?: string; dryRun?: boolean } = {},
): Promise<DuplicateResolveResult> => {
  const limit = options.limit ?? DEDUPE_FILES_MAX;
  if (!Number.isInteger(limit) || limit < 1 || limit > DEDUPE_FILES_MAX) throw new Error(`--limit is a whole number of files from 1 to ${DEDUPE_FILES_MAX}`);
  const taken: ReadSet[] = [];
  const skipped: DuplicateResolveResult['skipped'] = [];
  let files = 0;
  let looked = 0;
  let cursor = options.cursor ?? null;
  let more = false;
  read: for (;;) {
    // As many sets as could still be taken or looked at, each dropping a copy at least.
    const want = Math.min(DEDUPE_SETS_MAX - taken.length, EXAMINED_MAX - looked, Math.max(1, limit - files));
    const page = await readSets(cmd, scope, {
      ...(options.kind ? { kind: options.kind } : {}),
      ...(options.where ? { where: options.where } : {}),
      limit: want,
      ...(cursor ? { cursor } : {}),
    });
    for (const [index, read] of page.placed.entries()) {
      const { set, next } = read;
      if (!set.bulk) skipped.push({ key: set.key, reason: set.blocked ?? 'changed' });
      else if (taken.length > 0 && files + set.discard.length > limit) {
        more = true;
        break read;
      } else {
        taken.push(read);
        files += set.discard.length;
      }
      cursor = next;
      looked++;
      if (taken.length === DEDUPE_SETS_MAX || looked === EXAMINED_MAX) {
        more = index < page.placed.length - 1 || page.cursor !== null;
        break read;
      }
    }
    cursor = page.cursor;
    if (cursor === null) break;
  }
  const resolved = await resolveSets(cmd, scope, taken, options.dryRun === true);
  const counts = await countDuplicates(cmd, scope);
  return {
    ok: true,
    dryRun: options.dryRun === true,
    ...resolved,
    skipped,
    cursor: more ? cursor : null,
    more,
    remaining: remainingOf(counts, options.kind, options.where),
  };
};
