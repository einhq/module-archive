/**
 * The ways staged files leave their inbox, each journaled: filed into a library album (shared as
 * the album is, out of the inbox's suggestions, and moved with every link to them), or discarded
 * into the trash (out of the suggestions, then into trash batches). Staged files going anywhere
 * else leave the suggestions first the same way (`leaveSuggestedAlbums`). Either way the inbox's
 * duplicate findings are kept true as they go (`@archive/staging/duplicates`).
 *
 * A decision is planned before anything changes (`planFiling`, `snapshotGroups`): every move by
 * node id and every group link that will leave. `staging undo` goes by the audit trail, where every
 * write has the decision's id, and by what the server writes down of the groups (`recordLeft`).
 */

import type { GroupSnapshot } from '@archive/staging/api';
import type { Command } from '@ein/client';
import { isAdmin, isHiddenMode, shq, verifyAccess } from '@ein/client';
import { monotonicUlid } from '@std/ulid';
import { basename, dirname, join, resolve } from '@std/path';
import { groupsDirOf, parseStagedPath, stagedPlace, stagedSteps } from '@archive/staging/paths';
import { leaveSuggestedAlbums, snapshotGroups, suggestionsOf } from '@archive/staging/membership';
import { createJournalEntry, finishJournalEntry, type JournalDraft, type JournalEntry, journalTitle } from '@archive/staging/journal';
import { recordLeft } from '@archive/staging/left-groups';
import { forgetStaged, markTrashed, refreshReferences } from '@archive/staging/duplicates';
import { idsAt, nodesAt } from '@archive/staging/nodes-at';
import { takenNames } from '@archive/sources';
import { withAlbumLock } from '@archive/media/album-lock';
import { everyonesAccess } from '@archive/media/album-members';
import { takeName } from '@archive/media/free-name';
import { carryMediaStacks, MEDIA_STACKS_ATTR, mediaStackSource, parseAlbumMediaStacks } from '@archive/media/media-stacks';

const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error);

type Vfs = Command['sys']['vfs'];
type Access = Command['access'];

/** Paths per `access-set` and per `trash put`, so a command line stays short however many files there are. */
const COMMAND_CHUNK = 200;

/** Entries one trash batch holds at most. */
const TRASH_BATCH = 2_000;

/** One staged file filed: where it was staged, where it is now, and how many links to it followed. */
type FiledFile = { path: string; to: string; relinked: number };

/** A move or a trashing that did not happen, and why. */
type Failure = { path: string; error: string };

/**
 * Refuse staged `files` that are softlinks or that a softlink within the staging area leads to,
 * before anything changes: filing moves and shares a file where it lies, which for such a path is
 * somewhere else. A link in a folder that is filed goes along with the folder. A path the caller
 * finds nothing at is passed over, and where a link leads is said only to who may read the link.
 */
export const assertNoLinks = async (vfs: Vfs, access: Access, files: string[]): Promise<void> => {
  const found = await idsAt(vfs, access, files);
  const steps = new Map(files.filter((file) => found.has(file)).map((file) => [file, stagedSteps(file)]));
  // The caller got through every step, so they are read whether or not the caller may list each.
  const nodes = await nodesAt(vfs, { ...access, admin: true, seesHidden: true }, [...new Set([...steps.values()].flat())]);
  for (const [file, through] of steps) {
    // The first link on the way: what is found past it lies elsewhere.
    const link = through.find((step) => nodes.get(step)?.props.softlink !== undefined);
    if (link === undefined) continue;
    const { props } = nodes.get(link)!;
    const isReadable = (isAdmin(access) || verifyAccess(access, props, 'r')) && (!isHiddenMode(props.mode) || access.seesHidden === true);
    const leadsTo = isReadable ? `, which leads to ${resolve(dirname(link), props.softlink!)}` : '';
    const what = link === file ? `${link} is a link` : `${file} is reached through the link ${link}`;
    throw new Error(`nothing was filed: ${what}${leadsTo}; file what it leads to instead, or discard the link`);
  }
};

/**
 * Refuse staged `files` the caller may not move, before anything changes: moving one takes the
 * right to change it, and to take it out of its folder. One that is someone else's in the caller's
 * own staging area is an administrator's to give them (`staging-owner-repair`).
 */
export const assertMovable = async (vfs: Vfs, access: Access, files: string[]): Promise<void> => {
  const nodes = await nodesAt(vfs, access, files);
  const folders = new Map<string, boolean>();
  for (const folder of new Set(files.map((file) => dirname(file)))) {
    const props = await vfs.get(access, folder).then((node) => node.props, () => undefined);
    folders.set(folder, props !== undefined && verifyAccess(access, props, 'w') && verifyAccess(access, props, 'x'));
  }
  const refused = files.filter((file) => {
    const node = nodes.get(file);
    return !folders.get(dirname(file)) || !node || !verifyAccess(access, node.props, 'w');
  });
  if (refused.length === 0) return;
  const what = folders.get(dirname(refused[0])) ? refused[0] : dirname(refused[0]);
  throw new Error(`nothing was filed: ${refused.length} of ${filesWord(files.length)} cannot be moved, as you may not change ${what}`);
};

/** Staged files planned to be filed into `albumDir`: each one's move, and the groups they leave. */
type FilingPlan = {
  albumDir: string;
  moves: { id: string; from: string; to: string }[];
  groups: GroupSnapshot[];
  /** The files by the directory of their inbox's suggested groups. */
  inboxes: Map<string, string[]>;
};

/**
 * Plan filing staged `files` into `albumDir`, a directory of a library album outside staging,
 * reading only: each file under its own name or the first free one there (`takeName`, `takenNames`), with its
 * id, and the groups they will leave. An `albumDir` that is not there yet, one a
 * promote is about to move there, has the names of `movingIn` taken, the directory that will be it;
 * one that will be made is taken as empty. The caller checks it may make either.
 *
 * Throws for a file that is not staged, is a link or lies past one (`assertNoLinks`), or that the
 * caller may not move (`assertMovable`), and for an existing `albumDir` the caller cannot write into.
 */
export const planFiling = async (cmd: Command, files: string[], albumDir: string, movingIn?: string): Promise<FilingPlan> => {
  const { vfs } = cmd.sys;
  const unique = [...new Set(files)];
  if (parseStagedPath(albumDir) !== undefined) throw new Error(`${albumDir} is in staging, not in the library`);
  const inboxes = new Map<string, string[]>();
  for (const file of unique) {
    const albums = suggestionsOf(file);
    if (!albums) throw new Error(`not a staged file: ${file}`);
    inboxes.set(albums, [...inboxes.get(albums) ?? [], file]);
  }

  const dir = await vfs.get(cmd.access, albumDir).catch(() => undefined);
  if (dir && (!verifyAccess(cmd.access, dir.props, 'w') || !verifyAccess(cmd.access, dir.props, 'x'))) throw new Error(`cannot write into ${albumDir}`);
  const named = dir ? albumDir : movingIn !== undefined && await vfs.exists(cmd.access, movingIn) ? movingIn : undefined;
  const used = named ? await takenNames(vfs, cmd.access, named) : new Set<string>();

  await assertNoLinks(vfs, cmd.access, unique);
  const ids = await idsAt(vfs, cmd.access, unique);
  const missing = unique.find((file) => !ids.has(file));
  if (missing) throw new Error(`not found: ${missing}`);
  await assertMovable(vfs, cmd.access, unique);
  const moves = unique.map((file) => {
    return { id: ids.get(file)!, from: file, to: join(albumDir, takeName(basename(file), used)) };
  });

  const groups: GroupSnapshot[] = [];
  for (const [albumsPath, staged] of inboxes) groups.push(...await snapshotGroups(vfs, cmd.access, staged, albumsPath));
  return { albumDir, moves, groups, inboxes };
};

/** The library album a filing goes into. */
type FiledAlbum = { id: string; path: string };

/**
 * Bring what a person chose about the stacks of the files just filed into `album` (`ids`) from the
 * groups they left: a stack made by hand or with a chosen front, of its photos that were filed, and
 * each photo kept separate. A hidden photo comes into none, since everyone who reads the album reads
 * its manifest. A caller who may not change the album leaves its stacks as they are.
 *
 * A group that became the album (its id is the album's) has its own stacks there already. They are
 * put back when a refresh dropped them while the album had neither its member links nor its files.
 *
 * The caller holds the album's lock.
 */
const bringStacks = async (cmd: Command, plan: FilingPlan, album: FiledAlbum, ids: string[]): Promise<void> => {
  const { vfs } = cmd.sys;
  const chosen = plan.groups.filter((group) => mediaStackSource(group.attrs, []));
  if (chosen.length === 0 || ids.length === 0) return;
  const node = await vfs.get<Record<string, unknown>>(cmd.access, album.path);
  if (!verifyAccess(cmd.access, node.props, 'w')) return;

  const shown = await vfs.getNodesByIds(await everyonesAccess(cmd, album.path), ids);
  const became = plan.groups.find((group) => group.id === album.id);
  const own = new Set(became?.links.map((link) => link.id));
  const arriving = new Set(ids.filter((id) => shown.has(id) && !own.has(id)));
  const sources = chosen.filter((group) => group !== became).flatMap((group) => mediaStackSource(group.attrs, arriving) ?? []);

  const now = parseAlbumMediaStacks(node.attrs[MEDIA_STACKS_ATTR]);
  const before = became && chosen.includes(became) ? parseAlbumMediaStacks(became.attrs[MEDIA_STACKS_ATTR]) : undefined;
  const into = before && before.computedAt !== now?.computedAt ? before : now;
  const stacks = carryMediaStacks(into, sources, arriving) ?? into;
  if (stacks !== now) await vfs.update(cmd.access, album.path, { attrs: { [MEDIA_STACKS_ATTR]: stacks } });
};

/** What carrying out a filing plan did. */
type Filed = { filed: FiledFile[]; failed: Failure[]; groupsRemoved: string[]; groupsChanged: string[] };

/**
 * Carry out `plan` into `album`, whose `albumDir` exists by now:
 *
 * 1. each file is shared as `albumDir` is (`access-set --reference`), so a file that cannot be stays
 *    private where it was;
 * 2. the files leave their inbox's suggested albums, which group only what is still in the inbox;
 * 3. they move as planned in one `renameMany`, and the links to each — and to anything under it —
 *    follow in the same transactions, and what a person chose about their stacks comes along
 *    (`bringStacks`), both under the album's lock, so no refresh between them drops it;
 * 4. the files that moved lose their duplicate findings, and their byte twins left in the inbox
 *    are decided again (`forgetStaged`).
 *
 * A move that fails is answered in `failed`; the files that moved stay filed.
 */
export const applyFiling = async (cmd: Command, plan: FilingPlan, album: FiledAlbum): Promise<Filed> => {
  const { vfs } = cmd.sys;
  const files = plan.moves.map((move) => move.from);
  for (let i = 0; i < files.length; i += COMMAND_CHUNK) {
    const chunk = files.slice(i, i + COMMAND_CHUNK);
    // `-L`: a softlink put in a file's place since the plan was made is not followed.
    const share = await cmd.execute(`access-set -L --reference ${shq(plan.albumDir)} ${chunk.map(shq).join(' ')}`);
    if (share.code !== 0) throw new Error(share.stderr.trim() || `failed to share the files as ${plan.albumDir}`);
  }

  const result: Filed = { filed: [], failed: [], groupsRemoved: [], groupsChanged: [] };
  for (const [albumsPath, staged] of plan.inboxes) {
    const left = await leaveSuggestedAlbums(vfs, cmd.access, staged, albumsPath);
    result.groupsRemoved.push(...left.removed);
    result.groupsChanged.push(...left.changed);
  }

  const settled = await withAlbumLock(album.id, async () => {
    const outcomes = await vfs.renameMany(cmd.access, plan.moves.map(({ from, to }) => ({ from, to })), { failIfExists: true });
    await bringStacks(cmd, plan, album, plan.moves.filter((_, i) => outcomes[i].status === 'fulfilled').map((move) => move.id));
    return outcomes;
  });
  settled.forEach((outcome, i) => {
    const { from, to } = plan.moves[i];
    if (outcome.status === 'fulfilled') result.filed.push({ path: from, to, relinked: outcome.value.relinked });
    else result.failed.push({ path: from, error: messageOf(outcome.reason) });
  });
  await forgetStaged(cmd, plan.moves.filter((_, i) => settled[i].status === 'fulfilled'));
  return result;
};

/** The words a journal entry's summary uses for `count` files. */
export const filesWord = (count: number): string => `${count.toLocaleString('en')} ${count === 1 ? 'file' : 'files'}`;

/**
 * File staged `files` into `albumDir`, a directory of the library album `album` (`planFiling`,
 * `applyFiling`), one journal entry per staging category they come from, recorded as `file`
 * decisions. Answers what moved and the entries, with whose staging area each is in, put in `journal` as they are made; throws, once every entry is finished, when any
 * file did not move — the files that moved stay filed, and their entries undo them. A link among
 * `files` is refused before the first entry (`assertNoLinks`).
 */
export const fileStagedMany = async (
  cmd: Command,
  files: string[],
  albumDir: string,
  album: FiledAlbum & { title: string; created: boolean },
  journal: { user: string; id: string }[] = [],
): Promise<{ filed: FiledFile[]; journal: { user: string; id: string }[] }> => {
  const byCategory = new Map<string, { user: string; category: string; files: string[] }>();
  for (const file of new Set(files)) {
    const place = stagedPlace(file);
    if (!place) throw new Error(`not a staged file: ${file}`);
    const key = `${place.user}/${place.category}`;
    const entry = byCategory.get(key) ?? { ...place, files: [] };
    entry.files.push(file);
    byCategory.set(key, entry);
  }

  await assertNoLinks(cmd.sys.vfs, cmd.access, [...new Set(files)]);

  const filed: FiledFile[] = [];
  const failed: Failure[] = [];
  const { id: into } = await cmd.sys.vfs.get(cmd.access, albumDir);
  for (const { user, category, files: staged } of byCategory.values()) {
    // Every write of it has the filing's id, by which it is undone (`undoByTrail`).
    const deciding = cmd.forDecision(monotonicUlid());
    const plan = await planFiling(cmd, staged, albumDir);
    const entry = await createJournalEntry(cmd.sys.vfs, deciding.access, user, {
      category,
      action: 'file',
      files: plan.moves.length,
      summary: `${filesWord(plan.moves.length)} → ${album.created ? album.title : await journalTitle(cmd.sys.vfs, cmd.access, album.path, album.title)}`,
      albums: [album.id],
      ...(album.created ? { created: [album.id] } : {}),
    });
    journal.push({ user, id: entry.id });
    let state: 'done' | 'partial' = 'partial';
    try {
      await recordLeft(cmd.sys.vfs, cmd.access, entry.node, plan.groups, { into, ...(album.created ? { made: album.id } : {}) });
      const result = await applyFiling(deciding, plan, album);
      filed.push(...result.filed);
      failed.push(...result.failed);
      if (result.failed.length === 0) state = 'done';
    } finally {
      await finishJournalEntry(cmd.sys.vfs, deciding.access, entry, { state });
    }
  }
  if (failed.length > 0) {
    throw new Error(`${failed.length} of ${files.length} staged files did not move to ${albumDir}; the first, ${failed[0].path}: ${failed[0].error}`);
  }
  return { filed, journal };
};

/**
 * What `paths` are: how many staged originals they hold (a file is one, a folder the originals
 * within it), the files as read, and the folders. Read together (`nodesAt`); throws for a path
 * with nothing at it.
 */
const readTargets = async (vfs: Vfs, access: Access, paths: string[]) => {
  const targets = { count: 0, files: [] as { id: string; path: string; attrs: Record<string, unknown> }[], dirs: [] as string[] };
  const nodes = await nodesAt(vfs, access, paths);
  for (const path of paths) {
    const node = nodes.get(path) ?? await vfs.get(access, path, { follow: false });
    if (node.type === 'directory') {
      const buckets = await vfs.aggregate(access, { within: path, types: ['file'], where: [{ ref: 'sourceId', op: 'missing' }], group: [{ column: 'type' }] });
      targets.count += buckets.reduce((sum, bucket) => sum + bucket.count, 0);
      targets.dirs.push(path);
    } else {
      if (node.attrs.sourceId === undefined) targets.count++;
      targets.files.push({ id: node.id, path, attrs: node.attrs as Record<string, unknown> });
    }
  }
  return targets;
};

/** What a discard did: its entry, the originals it counted, its batches, the groups the files left, and what did not go. */
type Discarded = { journal: string; files: number; batches: string[]; groupsRemoved: string[]; groupsChanged: string[]; failed: Failure[] };

/** What a discard is recorded as, and what runs first. */
type DiscardOptions = {
  /** The trash batches' label. */
  label: string;
  /** The suggested groups the discard decided, for the journal. */
  groups?: { slug: string; name: string }[];
  /** `dedupe` for copies dropped by `staging dedupe`; `discard` otherwise. */
  action?: 'discard' | 'dedupe';
  /** The journal's summary; `<n> files discarded` otherwise. */
  summary?: (files: number) => string;
  /** Changes the decision makes before its files go, once its entry is made: a merge's fill-ins. */
  before?: () => Promise<void>;
};

/**
 * Discard `paths` — staged files and folders, all in `user`'s category `category` — into the
 * caller's trash, as one journal entry made before anything changes. `cmd` is the decision's
 * (`Command.forDecision`): every write has its id, by which it is undone (`undoDiscard`):
 *
 * 1. `options.before`, when given;
 * 2. their duplicate findings take the trashed form (`markTrashed`), so none is in the inbox's
 *    findings while they are in the trash;
 * 3. they leave the category's suggested groups (`leaveSuggestedAlbums`), a group left empty
 *    deleted;
 * 4. they go into trash batches of at most 2,000 entries, labelled `options.label`, whose ids are
 *    chosen beforehand, a few hundred paths per `trash put`;
 * 5. the copies of the originals among them, left in the inbox, are decided again, and their
 *    look-alikes left there checked again (`refreshReferences`).
 *
 * A step that fails stops there: a `trash put` that fails answers what it held in `failed`, and
 * anything else throws; either way the entry is `partial`, and undoing it restores the batches
 * that were made.
 */
export const discardStagedMany = async (cmd: Command, user: string, category: string, paths: string[], options: DiscardOptions): Promise<Discarded> => {
  const { vfs } = cmd.sys;
  const unique = [...new Set(paths)];
  const albumsPath = groupsDirOf(`${unique[0]}`);
  for (const path of unique) {
    const place = stagedPlace(path);
    if (place?.user !== user || place.category !== category) throw new Error(`not staged in ${user}'s ${category}: ${path}`);
  }
  const home = cmd.env.HOME;
  if (!home || home === '/') throw new Error('no home directory to keep the trash in');

  const targets = await readTargets(vfs, cmd.access, unique);
  const files = targets.count;
  const snapshots = albumsPath ? await snapshotGroups(vfs, cmd.access, unique, albumsPath) : [];
  const batches = Array.from({ length: Math.ceil(unique.length / TRASH_BATCH) }, () => monotonicUlid());
  const draft: JournalDraft = {
    category,
    action: options.action ?? 'discard',
    files,
    summary: options.summary ? options.summary(files) : `${filesWord(files)} discarded`,
    batches,
    ...(options.groups && options.groups.length > 0 ? { groups: options.groups } : {}),
  };
  const entry: JournalEntry = await createJournalEntry(vfs, cmd.access, user, draft);

  const result: Discarded = { journal: entry.id, files, batches: [], groupsRemoved: [], groupsChanged: [], failed: [] };
  let state: 'done' | 'partial' = 'partial';
  let marked: Awaited<ReturnType<typeof markTrashed>> | undefined;
  try {
    await recordLeft(vfs, cmd.access, entry.node, snapshots, {});
    await options.before?.();
    marked = await markTrashed(cmd, user, targets.files, targets.dirs);
    if (albumsPath) {
      const left = await leaveSuggestedAlbums(vfs, cmd.access, unique, albumsPath);
      result.groupsRemoved.push(...left.removed);
      result.groupsChanged.push(...left.changed);
    }
    const quotedLabel = shq(options.label);
    for (const [index, batch] of batches.entries()) {
      const inBatch = unique.slice(index * TRASH_BATCH, (index + 1) * TRASH_BATCH);
      for (let i = 0; i < inBatch.length; i += COMMAND_CHUNK) {
        const chunk = inBatch.slice(i, i + COMMAND_CHUNK);
        const put = await cmd.execute(`JSON_OUTPUT=1 trash put --batch=${batch} --label ${quotedLabel} ${chunk.map(shq).join(' ')}`);
        if (put.code !== 0) {
          const error = put.stderr.trim() || 'failed to move to the trash';
          result.failed.push(...unique.slice(index * TRASH_BATCH + i).map((path) => ({ path, error })));
          return result;
        }
        if (!result.batches.includes(batch)) result.batches.push(batch);
      }
    }
    state = 'done';
    return result;
  } finally {
    try {
      if (marked) await refreshReferences(cmd, user, state === 'done' ? marked.originals : marked.all, state === 'done' ? marked.peers : [...marked.peers, ...marked.ids]);
    } finally {
      await finishJournalEntry(vfs, cmd.access, entry, { state, batches: result.batches });
    }
  }
};
