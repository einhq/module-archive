/**
 * Undoing a discard by the audit trail: which files went to which trash, and where each came from, is read from
 * the records of its moves (`readDecision`), which no member can write. Neither the journal entry nor what the
 * trash says of a file is believed: both lie where a member may write.
 *
 * - The files come back through `trash restore`, with the caller's own authority. One that is not in that trash any
 *   more stays where it is, or is reported as gone with its batch.
 * - The suggested groups they left get them back as after a filing (`restoreLeft`).
 * - An undo cut off anywhere is finished by running it again: what it restored is in the trail too.
 */
import { accessOfUser, type Command, isAdmin, matchLinkAccess, shq } from '@ein/client';
import type { AuditRecord } from '@ein/api';
import { basename, dirname, resolve } from '@std/path';
import { monotonicUlid } from '@std/ulid';
import { recordPaths } from '@archive/staging/duplicates';
import { type LeftGroup, leftGroupsOf } from '@archive/staging/left-groups';
import { isAdministrator } from '@archive/staging/administrators';
import { withCategoryLocks } from '@archive/staging/lock';
import { idsAt, nodesAt } from '@archive/staging/nodes-at';
import { groupsDirOf, parseStagedPath, stagingRoots } from '@archive/staging/paths';
import { type Change, type Decision, type Due, isSettledBy, putBack, readDecision, READER } from '@archive/staging/trail';
import { isWhereItSays, leaveOtherGroups, restoreLeft, type Undoing } from '@archive/staging/trail-undo';
import type { UndoOutcome } from '@archive/staging/undo';

type Vfs = Command['sys']['vfs'];

/** Entries per `trash restore`, so a command line stays short. */
const COMMAND_CHUNK = 200;

/** A discarded file or folder in the trash: `<home>/.trash/<batch>/<entry>/<name>`. */
const TRASHED = /^(.+)\/\.trash\/([0-9A-Z]{26})\/([0-9A-Z]{26})\/[^/]+$/;

/** A batch of a trash, or an entry of one. */
const IN_TRASH = /^(.+)\/\.trash\/[0-9A-Z]{26}(?:\/[0-9A-Z]{26})?$/;

/**
 * A file or folder a discard put in a trash: where from, where to, that trash's home, batch and entry, the folder it was in
 * (its id), and where an undo has restored it to.
 */
export type Trashed = { id: string; from: string; to: string; home: string; batch: string; entry: string; folder?: string; restored: string[] };

/** What `decision` put in a trash from where `isOurs` says. */
export const trashedBy = (decision: Decision, isOurs: (from: string) => boolean): Trashed[] => {
  const trails = [...decision.trails.values()];
  /** What each entry of a trash was made with, by its path. */
  const entries = new Map(trails.flatMap(({ done }) => done.filter((record) => record.op === 'create').map((record) => [record.path, record.attrs ?? {}] as const)));
  const removed = new Set(trails.flatMap(({ done }) => done.filter((record) => record.op === 'delete').map((record) => record.path)));
  return trails.flatMap(({ id, done, undone }) =>
    done.flatMap((record): Trashed[] => {
      const match = record.path.match(TRASHED);
      if (!match || (record.op !== 'move' && record.op !== 'create')) return [];
      const made = entries.get(dirname(record.path));
      const said = made?.origPath?.to;
      // Into a trash on another mount a file is made and the staged one removed, which leaves no move.
      const from = record.op === 'move' ? record.fromPath : typeof said === 'string' && removed.has(said) ? said : undefined;
      if (from === undefined || !isOurs(from)) return [];
      const folder = made?.origParentId?.to;
      // Anybody's undo may have put it back where it was, but one that does not settle what is back put it nowhere else.
      const restored = undone.filter((each) => each.op === 'move' && each.fromPath === record.path && (isSettledBy(decision, each) || dirname(each.path) === dirname(from)))
        .map((each) => each.path);
      return [{ id, from, to: record.path, home: match[1], batch: match[2], entry: match[3], ...(typeof folder === 'string' ? { folder } : {}), restored }];
    })
  );
};

/** Which of `trashed` are in the trash still (`due`), back where they were or where an undo put them (`home`, with that path), somewhere else (`stayed`), or nowhere (`gone`). */
const sortTrashed = async (vfs: Vfs, trashed: Trashed[]) => {
  const sorted = { due: [] as Trashed[], home: [] as (Trashed & { now: string })[], stayed: [] as (Trashed & { now: string })[], gone: [] as Trashed[] };
  const [inTrash, names] = await Promise.all([idsAt(vfs, READER, trashed.map((each) => each.to)), vfs.resolveIdPaths(READER, [...new Set(trashed.map((each) => each.id))])]);
  for (const each of trashed) {
    const paths = names.get(each.id) ?? [];
    const now = paths.find((path) => path === each.from || each.restored.includes(path));
    if (inTrash.get(each.to) === each.id) sorted.due.push(each);
    else if (now !== undefined) sorted.home.push({ ...each, now });
    else if (paths.length > 0) sorted.stayed.push({ ...each, now: paths[0] });
    else sorted.gone.push(each);
  }
  return sorted;
};

/** `trashed` by the batch it went to: its path, and what of it went there. */
const byBatch = (trashed: Trashed[]): Map<string, Trashed[]> => {
  const batches = new Map<string, Trashed[]>();
  for (const each of trashed) {
    const path = dirname(dirname(each.to));
    const batch = batches.get(path);
    if (batch) batch.push(each);
    else batches.set(path, [each]);
  }
  return batches;
};

/**
 * Whether the caller may take files out of the trash in `home` for the decision that `made` made the entry of. An administrator's
 * authority goes by what is written there and in the decision's records, so only when an administrator made both: the trash
 * is the caller's own, or that of the administrator who decided it.
 */
const mayRestoreFrom = async (cmd: Command, made: AuditRecord, home: string): Promise<boolean> => {
  if (!isAdmin(cmd.access)) return true;
  if (made.uid === cmd.access.uid && resolve(cmd.env.HOME ?? '/') === home) return true;
  const name = basename(home);
  if (stagingRoots(name).homePath !== home) return false;
  const holder = await accessOfUser(cmd.sys.vfs, cmd.access, name).catch(() => undefined);
  return holder !== undefined && holder.uid === made.uid && await isAdministrator(cmd.sys.vfs, made.uid);
};

/**
 * Refuse what `due` cannot be restored for, before anything changes: a trash the caller cannot reach or may not go by
 * (`mayRestoreFrom`); a file hidden from the caller; and a folder it came from that is gone,
 * or whose path leads through a link now.
 */
export const assertRestorable = async (cmd: Command, made: AuditRecord, due: Trashed[]): Promise<void> => {
  const { vfs } = cmd.sys;
  for (const home of new Set(due.map((each) => each.home))) {
    if (!(await mayRestoreFrom(cmd, made, home))) {
      throw new Error(`its files are in the trash in ${home}, and no administrator put them there: whoever's trash that is can restore them`);
    }
  }
  for (const [batch, entries] of byBatch(due)) {
    if (!(await vfs.exists(cmd.access, batch).catch(() => false))) {
      throw new Error(`its files are in the trash in ${entries[0].home}, which you cannot reach: whoever discarded them can undo it`);
    }
  }
  const seen = await nodesAt(vfs, cmd.access, due.map((each) => each.to));
  const hidden = due.filter((each) => !seen.has(each.to));
  if (hidden.length > 0) throw new Error(`${hidden.length} of its files are hidden or closed to you: whoever discarded them can undo it while they show hidden things`);

  // As `trash restore` finds the folder: by its id, wherever it is now, and else by its path.
  const folders = await vfs.resolveIdPaths(cmd.access, [...new Set(due.flatMap((each) => each.folder ?? []))]);
  const real = new Map<string, boolean>();
  for (const { from, folder } of due) {
    const path = dirname(from);
    if (folders.get(folder ?? '')?.length) continue;
    if (!real.has(path)) real.set(path, await isWhereItSays(vfs, path));
    if (!real.get(path)) throw new Error(`${path}, which its files came from, is not there any more: make that folder again first`);
  }
};

/** Have the trash say of `due` what the trail does, which is what `trash restore` goes by. */
export const correctEntries = async (cmd: Command, due: Trashed[]): Promise<void> => {
  const { vfs } = cmd.sys;
  const nodes = await nodesAt(vfs, cmd.access, due.map((each) => dirname(each.to)));
  const wrong = due.flatMap(({ to, from, folder }): Due[] => {
    const path = dirname(to);
    const node = nodes.get(path);
    if (!node) return [];
    const changes = ([['origPath', from], ['origParentId', folder]] as const)
      .filter(([key, value]) => node.attrs[key] !== value)
      .map(([key, value]): Change => ({ part: 'attrs', key, expected: node.attrs[key], value }));
    return changes.length > 0 ? [{ id: node.id, path, changes }] : [];
  });
  const refused = wrong.length > 0 ? await putBack(vfs, cmd.access, wrong) : [];
  if (refused.length > 0) throw new Error(`${refused[0]} was changed meanwhile: undo it again`);
};

/** Restore `due` from their batches, a batch that holds nothing else as one. Answers what `trash restore` said of each batch it did not restore whole, by the batch's path. */
export const restore = async (cmd: Command, due: Trashed[]): Promise<Map<string, string>> => {
  const errors = new Map<string, string>();
  for (const [path, entries] of byBatch(due)) {
    const own = new Set(entries.map((each) => each.entry));
    const isWhole = (await cmd.sys.vfs.children(READER, path, { all: true })).every(({ name }) => own.has(name));
    const batch = basename(path);
    const refs = isWhole ? [batch] : [...own].map((entry) => `${batch}/${entry}`);
    for (let i = 0; i < refs.length; i += COMMAND_CHUNK) {
      const result = await cmd.execute(`HOME=${shq(entries[0].home)} JSON_OUTPUT=1 trash restore ${refs.slice(i, i + COMMAND_CHUNK).map(shq).join(' ')}`);
      if (result.code !== 0) errors.set(path, result.stderr.trim().replace(/^trash: /, '') || 'not restored');
    }
  }
  return errors;
};

/**
 * Take away the entries and batches `decision` made in a trash that hold nothing: those of a discard, or of an undo, that was cut
 * off. One that holds something is refused, and stays, and so does anything else that has its name now.
 */
export const tidyTrash = async (cmd: Command, decision: Decision): Promise<void> => {
  const { vfs } = cmd.sys;
  const { made } = decision;
  const ids = new Map(
    [...decision.trails.values()].flatMap(({ id, type, done }) =>
      type === 'directory' ? done.filter((record) => record.op === 'create' && IN_TRASH.test(record.path)).map((record) => [record.path, id] as const) : []
    ),
  );
  const paths = [...ids.keys()];
  const may = new Map<string, boolean>();
  for (const home of new Set(paths.map((path) => path.match(IN_TRASH)![1]))) may.set(home, await mayRestoreFrom(cmd, made, home));
  const there = await idsAt(vfs, READER, paths.filter((path) => may.get(path.match(IN_TRASH)![1])));
  const own = (path: string) => there.get(path) === ids.get(path);
  const isEntry = (path: string) => !dirname(path).endsWith('/.trash');
  // The entries first, which a batch is empty without.
  for (const some of [paths.filter((path) => own(path) && isEntry(path)), paths.filter((path) => own(path) && !isEntry(path))]) {
    if (some.length > 0) await vfs.unlinkMany(cmd.access, some);
  }
};

/** `groups` with the links to what is `home` under another path than it was discarded from leading there, as far as that is in the group's category. */
const followHome = (groups: LeftGroup[], home: (Trashed & { now: string })[]): LeftGroup[] => {
  const moved = new Map(home.filter((each) => each.now !== each.from).map((each) => [each.from, each.now]));
  if (moved.size === 0) return groups;
  return groups.map((group) => {
    const now = (target: string): string => {
      for (let at = target; at !== '/' && at !== '.'; at = dirname(at)) {
        const to = moved.get(at);
        if (to !== undefined) return groupsDirOf(to) === dirname(group.path) ? `${to}${target.slice(at.length)}` : target;
      }
      return target;
    };
    return {
      ...group,
      links: group.links.map((link) => ({ ...link, target: now(link.target) })),
      ...(group.cover !== undefined ? { cover: now(group.cover) } : {}),
    };
  });
};

/**
 * Undo the discard out of `user`'s staging area whose journal entry the record `made` says was made, with the caller's own
 * authority, which has to reach the trash the files went to:
 *
 * 1. what is still in the trash it was put in is restored to the folder it was in (`trash restore`);
 * 2. the files that are back have their duplicate findings decided again (`recordPaths`);
 * 3. the suggested groups get the links back whose files are (`restoreLeft`), holding the category's lock.
 *
 * Refused, with nothing changed, when the files cannot be restored (`assertRestorable`), and when none could be. The files are
 * restored with no lock held, since that command runs in the caller's shell: the organizer may group them before their groups
 * have them back, and they are taken out of that group again (`leaveOtherGroups`).
 */
export const undoDiscard = async (cmd: Command, user: string, made: AuditRecord): Promise<UndoOutcome> => {
  const { vfs } = cmd.sys;
  const undoing: Undoing = {
    cmd: cmd.forDecision(monotonicUlid(), made.id),
    writer: cmd.access,
    decision: await readDecision(vfs, made, cmd.access),
    outcome: { restored: 0, groups: [], stayed: [] },
    changed: new Set(),
  };
  const { outcome } = undoing;
  const isStagedHere = (path: string) => parseStagedPath(path)?.user === user;
  let trashed = trashedBy(undoing.decision, isStagedHere);
  let sorted = await sortTrashed(vfs, trashed);
  let errors = new Map<string, string>();
  if (sorted.due.length > 0) {
    await assertRestorable(undoing.cmd, made, sorted.due);
    await correctEntries(undoing.cmd, sorted.due);
    errors = await restore(undoing.cmd, sorted.due);
    trashed = trashedBy(await readDecision(vfs, made, cmd.access), isStagedHere);
    sorted = await sortTrashed(vfs, trashed);
    // With nothing back, the entry is to be undone again once what stands in the way is gone.
    if (sorted.due.length > 0 && sorted.home.length === 0) throw new Error(`no file could be restored: ${[...errors.values()][0] ?? 'they are still in the trash'}`);
  }
  outcome.restored = sorted.home.length;
  if (sorted.home.length > 0) await recordPaths(undoing.cmd, sorted.home.map((each) => each.now));

  const left = await leftGroupsOf(vfs, made.nodeId);
  const groups = followHome(left?.groups ?? [], sorted.home);
  // One whose files came back to another category, their folder having moved there, does not get them.
  const away = sorted.home.filter((each) => groupsDirOf(each.now) !== groupsDirOf(each.from)).map((each) => each.from);
  for (const { path, links } of groups) if (links.some(({ target }) => away.some((from) => target === from || target.startsWith(`${from}/`)))) undoing.changed.add(path);
  await withCategoryLocks(groups.map((group) => dirname(group.path)), async () => {
    undoing.decision = await readDecision(vfs, made, cmd.access);
    // One no undo restored was brought back by hand.
    const elsewhere = await leaveOtherGroups(undoing, groups, trashed.filter((each) => each.restored.length === 0));
    await restoreLeft(undoing, groups, undefined, elsewhere);
    await matchLinkAccess(vfs, [...new Set(groups.flatMap((group) => group.links.map((link) => link.target)))]);
  });

  await tidyTrash(undoing.cmd, undoing.decision);
  for (const { now, from } of sorted.stayed) outcome.stayed.push(await vfs.get(cmd.access, now).then(() => now, () => from));
  const total = byBatch(trashed);
  for (const [path, entries] of byBatch(sorted.gone)) {
    const count = total.get(path)!.length;
    outcome.stayed.push(`trash batch ${basename(path)}: ${entries.length === count ? 'not in the trash' : `${entries.length} of ${count} are not in the trash any more`}`);
  }
  for (const path of byBatch(sorted.due).keys()) outcome.stayed.push(`trash batch ${basename(path)}: ${errors.get(path) ?? 'not restored'}`);
  return { ...outcome, changed: [...undoing.changed].sort() };
};
