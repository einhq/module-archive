/**
 * What a phone sends again. A backup app keeps its own list of what it has sent, so a phone that was
 * reset, or has the app anew, sends every photo once more. A category whose setting `resent` is
 * `remove`, which a phone's is, takes those away by itself:
 *
 * - a photo whose bytes the library or the staging area has is an exact copy, and is merged into the
 *   file kept and discarded as `staging dedupe --apply` does;
 * - a photo that was sent before and has been discarded or deleted since is discarded again. The server
 *   writes down the checksum of every photo that arrives in such a category (`noteSent`), per account, so a
 *   phone let in under a new name is known too. The record is the administrator's alone, and goes with the home.
 *
 * Each round is a journal entry that `staging undo` takes. What comes back into the category, by an undo or
 * out of the trash, stays, as does what a person moved there: the audit trail says which files those are.
 */
import type { StagingResent } from '@archive/staging/api';
import { isIndexableMedia } from '@archive/media/event-rules';
import { CATEGORY_ATTR, type CategoryEntry, parseCategorySettings } from '@archive/staging/category';
import { DEDUPE_FILES_MAX, DEDUPE_SETS_MAX, dedupeKeys, dedupeScope } from '@archive/staging/dedupe';
import { setKey } from '@archive/staging/duplicate-read';
import { findingOf } from '@archive/staging/duplicates';
import { discardStagedMany } from '@archive/staging/file';
import { idsAt } from '@archive/staging/nodes-at';
import { categoryPath, stagedPlace, stagingRoots } from '@archive/staging/paths';
import { ensureRecords, recordsPath } from '@archive/staging/server-records';
import { checksumsOf } from '@archive/staging/takeout-repair';
import { FIRST_ID, READER, readTrail, trailsOf } from '@archive/staging/trail';
import { ADMIN_ACCESS, type AttrCondition, type Command, NOT_DERIVED, verifyAccess } from '@ein/client';
import { dirname } from '@std/path';
import { monotonicUlid } from '@std/ulid';

type Vfs = Command['sys']['vfs'];

/** The attr that says a staged file had been sent before when it arrived. */
export const RESENT_ATTR = 'resent';

/** When the file was found to have been sent before, and the bytes that is said of. */
type ResentMark = { at: string; sha256: string };

const KIND = 'sent';

const CHECKSUM = /^[0-9a-f]{64}$/;

const PAGE = 1_000;

/** The directory of what the account with the home `homeId` has been sent, made when it is not there. */
const sentDir = async (vfs: Vfs, homeId: string): Promise<string> => {
  const at = `${recordsPath(KIND)}/${homeId}`;
  if (!(await vfs.exists(ADMIN_ACCESS, at))) {
    await vfs.ensure(ADMIN_ACCESS, 'directory', await ensureRecords(vfs, KIND), homeId, { props: { uid: ADMIN_ACCESS.uid, gid: ADMIN_ACCESS.gid, mode: 0o700 } });
  }
  return at;
};

/** Write down in `dir` that `sha256` was sent as the file `id`. Answers the file it was first written down as, which may be this one. */
const noteSent = async (vfs: Vfs, dir: string, sha256: string, id: string): Promise<string> => {
  const record = await vfs.ensure<{ file?: string }>(ADMIN_ACCESS, 'file', dir, sha256, {
    props: { uid: ADMIN_ACCESS.uid, gid: ADMIN_ACCESS.gid, mode: 0o600, tier: 'db' },
    attrs: { file: id },
  });
  return record.attrs.file ?? id;
};

const homeIdOf = async (vfs: Vfs, user: string): Promise<string> => (await vfs.get(ADMIN_ACCESS, stagingRoots(user).homePath)).id;

/**
 * Write down the arrival of the staged original `file` at `path` when its category takes away what is sent
 * again. Answers the mark it is to get: when an older file was sent with its bytes, and it has none for them.
 */
export const noteArrival = async (vfs: Vfs, path: string, file: { id: string; attrs: Record<string, unknown> }): Promise<ResentMark | undefined> => {
  const place = stagedPlace(path);
  const { sha256 } = file.attrs;
  if (!place || typeof sha256 !== 'string' || !CHECKSUM.test(sha256)) return undefined;
  const category = await vfs.get<Record<string, unknown>>(ADMIN_ACCESS, categoryPath(place.user, place.category)).catch(() => undefined);
  if (!category || parseCategorySettings(category.attrs[CATEGORY_ATTR], place.category).resent !== 'remove') return undefined;
  const first = await noteSent(vfs, await sentDir(vfs, await homeIdOf(vfs, place.user)), sha256, file.id);
  // Ids are in the order files arrived in: one older than the file written down is no second sending.
  const isMarked = (file.attrs[RESENT_ATTR] as ResentMark | undefined)?.sha256 === sha256;
  return first < file.id && !isMarked ? { at: new Date().toISOString(), sha256 } : undefined;
};

/**
 * Write down every photo that ever arrived in `category` of `user`'s, as the audit trail has it, before the category
 * starts to take away what is sent again. One that is there now is written down as itself, so it is no second sending.
 * Answers how many photos that is; with `dryRun` nothing is written. It can be stopped, and run again.
 */
export const noteHistory = async (vfs: Vfs, user: string, category: string, { dryRun = false, signal }: { dryRun?: boolean; signal?: AbortSignal } = {}): Promise<number> => {
  const made = await readTrail(vfs, { op: 'create', pathPrefix: category, nodeTypes: ['file'] });
  const paths = new Set(made.map((record) => record.path));
  const isUnderFile = (path: string): boolean => {
    for (let at = dirname(path); at.length > category.length; at = dirname(at)) if (paths.has(at)) return true;
    return false;
  };
  const checksums = await checksumsOf(vfs, made.filter((record) => record.path.startsWith(`${category}/`) && !isUnderFile(record.path)).map((record) => record.nodeId));
  const here = new Map<string, string>();
  let after: { value: string | null; id: string } | undefined;
  for (;;) {
    const rows = await vfs.query(READER, {
      within: category,
      types: ['file'],
      where: [{ ref: 'sha256', op: 'exists' }, NOT_DERIVED],
      ...(after ? { after } : {}),
      limit: PAGE,
    });
    for (const { id, node } of rows) {
      const attrs = node.attrs as Record<string, unknown>;
      if (typeof attrs.sha256 === 'string' && isIndexableMedia({ id, type: node.type, attrs }) && !here.has(attrs.sha256)) here.set(attrs.sha256, id);
    }
    if (rows.length < PAGE) break;
    after = { value: null, id: rows[rows.length - 1].id };
  }
  const sent = new Map([...checksums].map(([id, sha256]) => [sha256, id]));
  for (const [sha256, id] of here) sent.set(sha256, id);
  if (dryRun || sent.size === 0) return sent.size;

  const dir = await sentDir(vfs, await homeIdOf(vfs, user));
  for (const [sha256, id] of sent) {
    signal?.throwIfAborted();
    if (!CHECKSUM.test(sha256)) continue;
    const first = await noteSent(vfs, dir, sha256, id);
    if (here.has(sha256) && first !== id) await vfs.update(ADMIN_ACCESS, `${dir}/${sha256}`, { attrs: { file: id } });
  }
  return sent.size;
};

/** Drop what was written down for homes that are gone. */
export const sweepSent = async (vfs: Vfs): Promise<void> => {
  const root = recordsPath(KIND);
  if (!(await vfs.exists(ADMIN_ACCESS, root))) return;
  const homes = (await vfs.children(ADMIN_ACCESS, root, { attrs: [] })).map((child) => child.name);
  // Core up to 0.3.23 throws for a node that is gone while a folder of another machine is mounted.
  const there = await vfs.getParentLinksByIds({ ...ADMIN_ACCESS, seesHidden: true }, homes).catch(() => undefined);
  if (!there) return;
  const gone = homes.filter((id) => !there.get(id)?.length).map((id) => `${root}/${id}`);
  if (gone.length > 0) await vfs.unlinkMany(ADMIN_ACCESS, gone, { recursive: true });
};

type Found = { id: string; path: string; attrs: Record<string, unknown> };

/** Those of `files`, all in the category at `category`, that never came into it from elsewhere, themselves or with a folder they lie in. */
const neverBroughtIn = async (vfs: Vfs, category: string, files: Found[]): Promise<Found[]> => {
  const foldersOf = (path: string): string[] => {
    const folders: string[] = [];
    for (let at = dirname(path); at.length > category.length; at = dirname(at)) folders.push(at);
    return folders;
  };
  const folders = await idsAt(vfs, READER, [...new Set(files.flatMap((file) => foldersOf(file.path)))]);
  const moves = await trailsOf(vfs, [...new Set([...files.map((file) => file.id), ...folders.values()])], FIRST_ID, 'move');
  const isBroughtIn = (id: string | undefined): boolean =>
    id !== undefined && (moves.get(id) ?? []).some(({ path, fromPath }) => path.startsWith(`${category}/`) && !fromPath?.startsWith(`${category}/`));
  return files.filter((file) => !isBroughtIn(file.id) && !foldersOf(file.path).some((folder) => isBroughtIn(folders.get(folder))));
};

/** The files of `category` that meet `where` and `isOne`, arrived `before` then, and that the caller may take away unasked. */
const takeable = async (
  cmd: Command,
  category: CategoryEntry,
  before: number,
  where: AttrCondition[],
  isOne: (attrs: Record<string, unknown>) => boolean,
): Promise<Found[]> => {
  const found: Found[] = [];
  let after: { value: string | null; id: string } | undefined;
  for (;;) {
    const rows = await cmd.sys.vfs.query(cmd.access, { within: category.path, types: ['file'], where: [...where, NOT_DERIVED], ...(after ? { after } : {}), limit: PAGE });
    for (const { id, absPath, node } of rows) {
      const attrs = node.attrs as Record<string, unknown>;
      if (isOne(attrs) && (node.props.birthtime?.timestamp ?? 0) <= before && verifyAccess(cmd.access, node.props, 'w')) found.push({ id, path: absPath, attrs });
    }
    if (rows.length < PAGE) break;
    after = { value: null, id: rows[rows.length - 1].id };
  }
  return found.length > 0 ? await neverBroughtIn(cmd.sys.vfs, category.path, found) : [];
};

/** The exact copies in `category` of `user`'s to take away, and the photos there sent before that nothing in EiN is a copy of. */
const findResent = async (cmd: Command, user: string, category: CategoryEntry, before: number): Promise<{ copies: Found[]; sentBefore: Found[] }> => {
  const isCopy = (attrs: Record<string, unknown>) => findingOf(attrs)?.kind === 'exact';
  return {
    copies: await takeable(cmd, category, before, [
      { ref: { path: ['duplicate', 'inbox'] }, op: 'eq', value: user },
      { ref: { path: ['duplicate', 'kind'] }, op: 'eq', value: 'exact' },
    ], isCopy),
    sentBefore: await takeable(
      cmd,
      category,
      before,
      [{ ref: { path: [RESENT_ATTR, 'at'] }, op: 'exists' }],
      (attrs) => !isCopy(attrs) && (attrs[RESENT_ATTR] as ResentMark).sha256 === attrs.sha256,
    ),
  };
};

/** Whether `category` of `user`'s holds anything for `removeResent` to take away. */
export const holdsResent = async (cmd: Command, user: string, category: CategoryEntry, before: number): Promise<boolean> => {
  if (category.settings.resent !== 'remove') return false;
  const { copies, sentBefore } = await findResent(cmd, user, category, before);
  return copies.length + sentBefore.length > 0;
};

const photos = (count: number): string => `${count.toLocaleString('en')} ${count === 1 ? 'photo' : 'photos'}`;

/** Take away what was sent again to `category` and arrived `before` then, into the trash of `user`, who is the caller. */
export const removeResent = async (cmd: Command, user: string, category: CategoryEntry, before: number): Promise<StagingResent> => {
  const result: StagingResent = { user, category: category.name, copies: 0, sentBefore: 0, journal: [] };
  if (category.settings.resent !== 'remove') return result;
  const { label } = category.settings;
  const { copies, sentBefore } = await findResent(cmd, user, category, before);

  for (let start = 0; start < copies.length;) {
    const members = new Set<string>();
    const keys = new Set<string>();
    for (; start < copies.length && members.size < DEDUPE_FILES_MAX; start++) {
      const key = setKey('exact', findingOf(copies[start].attrs)!.of!);
      if (!keys.has(key) && keys.size === DEDUPE_SETS_MAX) break;
      keys.add(key);
      members.add(copies[start].id);
    }
    const round = await dedupeKeys(cmd, { ...dedupeScope(user, category.path), members }, [...keys], {
      told: { label: `Already in EiN, from ${label}`, summary: (count) => `${photos(count)} removed, already in EiN` },
    });
    result.copies += round.discarded;
    if (round.journal) result.journal.push(round.journal);
  }

  for (let start = 0; start < sentBefore.length; start += DEDUPE_FILES_MAX) {
    const paths = sentBefore.slice(start, start + DEDUPE_FILES_MAX).map((file) => file.path);
    const discarded = await discardStagedMany(cmd.forDecision(monotonicUlid()), user, category.name, paths, {
      label: `Sent again to ${label}`,
      summary: (count) => `${photos(count)} sent again removed, discarded or deleted before`,
    });
    result.journal.push(discarded.journal);
    if (discarded.failed.length > 0) {
      throw new Error(`${discarded.failed.length} of ${paths.length} files did not go to the trash, the first ${discarded.failed[0].path}: ${discarded.failed[0].error}`);
    }
    result.sentBefore += discarded.files;
  }
  return result;
};
