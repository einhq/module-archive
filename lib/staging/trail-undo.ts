/**
 * Undoing a filing or a promote by the audit trail: what it did is read back from the records of its writes
 * (`readDecision`), which no member can write, and each thing goes back to what the first of them says it was.
 * The trail cannot give back the suggested groups the files came from, so the server's own record of those
 * does (`leftGroupsOf`). The journal entry is not read.
 *
 * - A value goes back only while it is what the filing, or the album, gave it (`putBackUnder`). One changed
 *   since stays, and is reported.
 * - A file moved out of the album since stays where it is, and so does everything decided about it. So does
 *   one moved out of a folder that was filed.
 * - A suggested group gets the members back whose files are, whatever else happened to it since: one that is
 *   gone is made again of them.
 * - A link to a library photo the filing made in the album goes, while it is still there.
 * - The album the filing made goes when nothing else is in it: the group that became it is that group again.
 * - An undo cut off anywhere is finished by running it again: its own writes are in the trail too.
 */
import { type Command, isAdmin, matchLinkAccess, shq } from '@ein/client';
import type { AuditRecord } from '@ein/api';
import { basename, dirname } from '@std/path';
import { monotonicUlid } from '@std/ulid';
import { withAlbumLock } from '@archive/media/album-lock';
import { PROFILE_NAME } from '@archive/media/album-profile';
import { writeAlbumSpan } from '@archive/media/album-span';
import { MEDIA_STACKS_ATTR } from '@archive/media/media-stacks';
import { AUTO_ORIGIN, type AutoAlbumMeta, COVER_LINK_NAME, freeLinkName, isMemberKey, isUserEdited, linkSpec, toggleMembers } from '@archive/staging/auto-album';
import { attrsHolding, type LeftGroup, leftGroupsOf } from '@archive/staging/left-groups';
import { withCategoryLocks } from '@archive/staging/lock';
import { groupsLinking, leaveGroups } from '@archive/staging/membership';
import { idsAt } from '@archive/staging/nodes-at';
import { defaultOwnerOf, filedByCaller, forgetFiled, takeBack } from '@archive/staging/ownership';
import { groupsDirOf, parseStagedPath } from '@archive/staging/paths';
import { type Decision, isSettledBy, putBack, readDecision, READER, readTrail, same, type Trail, trailsOf } from '@archive/staging/trail';
import { putBackUnder, putBackValues, valuesBefore } from '@archive/staging/trail-values';
import { NON_MEMBER_LINK_NAMES } from '@archive/media/types';
import { clearAlbum, deleteIfEmpty, isLeftEmpty, leaveSeries, stacksBack, type UndoOutcome } from '@archive/staging/undo';

type Vfs = Command['sys']['vfs'];
type Access = Command['access'];

const FILES_DIR = 'files';
const AUTO_ALBUM = 'autoAlbum';

/** Share links taken off an album that is one no more. */
const LINKS_MAX = 1000;

/** A file or folder a decision moved out of staging: where from, where to, whether an undo has moved it since (`isTurned`), and whether that had it back (`isSettledBy`). */
type Moved = { id: string; from: string; to: string; last: string; isOne: boolean; isTurned: boolean; isBack: boolean };

const messageOf = (reason: unknown): string => reason instanceof Error ? reason.message : String(reason);

/** An undo under way. */
export type Undoing = {
  /** Its commands and writes, which carry its id, with the caller's authority. */
  cmd: Command;
  /** Who gives a value back: the server, to who made the decision and to an administrator, since the trail says what it was. Anyone else does with their own authority. */
  writer: Access;
  decision: Decision;
  outcome: UndoOutcome;
  changed: Set<string>;
};

/** Whether `folder` is there under that very path, not reached through a link someone put in it. */
export const isWhereItSays = async (vfs: Vfs, folder: string): Promise<boolean> => {
  const node = await vfs.get(READER, folder).catch(() => undefined);
  return node !== undefined && ((await vfs.resolveIdPaths(READER, [node.id])).get(node.id)?.includes(folder) ?? false);
};

/** The one of `roots` that `path` is, or lies under. */
const rootOf = <T>(path: string, roots: ReadonlyMap<string, T>): T | undefined => {
  for (let at = path; at !== '/' && at !== '.'; at = dirname(at)) if (roots.has(at)) return roots.get(at);
  return undefined;
};

/** What was moved, by each path the records name it, or what is under it, at. */
const byPath = <T extends Pick<Moved, 'from' | 'to'>>(moved: T[]): Map<string, T> => new Map(moved.flatMap((move) => [[move.from, move], [move.to, move]] as const));

/** `path`, or `path-2`, `path-3`, … — the first with nothing at it. */
const freePath = async (vfs: Vfs, path: string): Promise<string> => {
  let free = path;
  for (let n = 2; await vfs.exists(READER, free, { follow: false }); n++) free = `${path}-${n}`;
  return free;
};

/** Whether `path` is `wanted`, or a name `freePath` gives in its place. */
const isInPlaceOf = (path: string, wanted: string): boolean => path === wanted || (path.startsWith(`${wanted}-`) && /^\d+$/.test(path.slice(wanted.length + 1)));

const idsOf = async (vfs: Vfs, paths: string[]): Promise<Map<string, string>> => paths.length > 0 ? await idsAt(vfs, READER, [...new Set(paths)]) : new Map();

/** What `trails` moved out of `user`'s staging area, but for a group that became an album. */
const movedOut = (decision: Decision, trails: Trail[], user: string): Moved[] =>
  trails.flatMap((trail) => {
    const turns = trail.undone.filter((record) => record.op === 'move');
    const moves = trail.type === 'album' ? [] : trail.done.filter((record) => record.op === 'move');
    if (moves.length === 0 || parseStagedPath(moves[0].fromPath!)?.user !== user) return [];
    return [{
      id: trail.id,
      from: moves[0].fromPath!,
      to: moves[moves.length - 1].path,
      last: moves[moves.length - 1].id,
      // Two names of one file, both filed: neither is known to be the one that was the other.
      isOne: moves.every((move, i) => i === 0 || move.fromPath === moves[i - 1].path),
      isTurned: turns.length > 0,
      isBack: turns.some((record) => isSettledBy(decision, record)),
    }];
  });

/** Which of `moved` are back where they were staged (`home`), which can go there and where they are (`due`), which stay, and a folder one of those cannot go back to since it is gone (`homeless`). */
const sortMoved = async (
  vfs: Vfs,
  moved: Moved[],
): Promise<{ home: Moved[]; due: (Moved & { now: string })[]; stayed: { now: string; from: string }[]; at: Map<string, string>; homeless?: string }> => {
  const sorted: Awaited<ReturnType<typeof sortMoved>> = { home: [], due: [], stayed: [], at: new Map() };
  const names = moved.length > 0 ? await vfs.resolveIdPaths(READER, moved.map((move) => move.id)) : new Map<string, string[]>();
  const unsure = moved.filter((move) => names.get(move.id)?.length === 1 && !names.get(move.id)!.includes(move.to));
  const after = unsure.reduce((first, move) => move.last < first ? move.last : first, unsure[0]?.last ?? '');
  const since = await trailsOf(vfs, unsure.map((move) => move.id), after, 'move');
  const real = new Map<string, boolean>();
  for (const folder of new Set(moved.map((move) => dirname(move.from)))) real.set(folder, await isWhereItSays(vfs, folder));
  for (const move of moved) {
    const paths = names.get(move.id) ?? [];
    if (paths.length === 0) continue;
    if (move.isOne && paths.includes(move.from)) {
      sorted.home.push(move);
      sorted.at.set(move.id, move.from);
      continue;
    }
    // The album may have another name since: what counts is that the file itself was moved nowhere. Of
    // several names it is then not known which is the filed one.
    const isUnmoved = paths.length === 1 && !since.get(move.id)?.some((record) => record.id > move.last);
    const now = paths.includes(move.to) ? move.to : isUnmoved ? paths[0] : undefined;
    sorted.at.set(move.id, now ?? paths[0]);
    // Back once, and moved again since: that is somebody's choice.
    const isDue = now !== undefined && move.isOne && !move.isBack;
    if (isDue && real.get(dirname(move.from))) sorted.due.push({ ...move, now });
    else sorted.stayed.push({ now: now ?? paths[0], from: move.from });
    if (isDue && !real.get(dirname(move.from))) sorted.homeless ??= dirname(move.from);
  }
  return sorted;
};

/** Take out of the album at `at` the links to photos hidden from who promoted the group `group`, which a promote cut off had not yet: they are in no group. */
const dropHidden = async (undoing: Undoing, group: LeftGroup, at: string): Promise<void> => {
  const { vfs } = undoing.cmd.sys;
  const shown = new Set(group.links.map((link) => link.target));
  const others = (await vfs.children(READER, at, { all: true })).filter(({ name, node: { props } }) =>
    props.softlink !== undefined && !shown.has(props.softlink) && name !== COVER_LINK_NAME
  );
  const ids = await idsOf(vfs, others.map((child) => child.node.props.softlink!));
  const members = new Set(group.members);
  const hidden = others.filter((child) => members.has(ids.get(child.node.props.softlink!) ?? ''));
  if (hidden.length > 0) await vfs.unlinkMany(undoing.writer, hidden.map(({ name }) => `${at}/${name}`));
};

/**
 * Make the album at `at`, that the group `group` became, that group again at `home`: out of the library, with
 * nothing in it but links of its own, and with the attrs, owner and access it had. Its member links are `joinGroup`'s.
 */
const becomeGroup = async (undoing: Undoing, group: LeftGroup, at: string, home: string): Promise<void> => {
  const { cmd, writer, decision } = undoing;
  const { vfs } = cmd.sys;
  const own = new Set(group.links.map((link) => link.target));
  if (at !== home) {
    await leaveSeries(cmd, at);
    await clearAlbum(vfs, cmd.access, at, ({ name, node }) => name !== COVER_LINK_NAME && own.has(node.props.softlink ?? ''));
    await vfs.rename(cmd.access, dirname(at), basename(at), dirname(home), basename(home), { failIfExists: true });
  }
  if (decision.trails.get(group.id)?.undone.some((record) => record.attrs?.origin !== undefined && isSettledBy(decision, record))) return;
  const node = await vfs.get<Record<string, unknown>>(READER, home, { follow: false });
  const held = new Set((await vfs.children(READER, home, { all: true })).filter(({ name }) => name !== COVER_LINK_NAME).map((child) => child.node.props.softlink));
  const cleared = Object.fromEntries(Object.keys(node.attrs).filter((key) => !(key in group.attrs)).map((key) => [key, null]));
  const [settled] = await vfs.updateMany(writer, [home], {
    follow: false,
    props: { ...group.props, acl: [] },
    attrs: { ...cleared, ...attrsHolding(group, group.links.filter((link) => held.has(link.target)).map((link) => link.id)) },
    guard: ({ id }) => {
      if (id !== group.id) throw new Error(`something else is at ${home} now`);
    },
  });
  if (settled.status === 'rejected') throw settled.reason;
};

/** Where the group `group` is, or `undefined` when it is gone; `removed` when an undo cut off had made it again and somebody has removed it since. */
const findGroup = async (undoing: Undoing, group: LeftGroup): Promise<string | 'removed' | undefined> => {
  const { cmd: { sys: { vfs } }, decision } = undoing;
  const groupsDir = dirname(group.path);
  const made = [...decision.trails.values()].flatMap((trail) =>
    trail.type === 'album' ? trail.undone.filter((record) => record.op === 'create' && isInPlaceOf(record.path, group.path)) : []
  );
  const settled = made.filter((record) => isSettledBy(decision, record));
  const ids = [group.id, ...[...settled, ...made].map((record) => record.nodeId)];
  const paths = await vfs.resolveIdPaths(READER, [...new Set(ids)]);
  for (const id of ids) {
    const path = paths.get(id)?.find((one) => dirname(one) === groupsDir);
    if (path !== undefined) return path;
  }
  if (settled.length > 0) return 'removed';
  // Made again by the undo of another decision about it: it says when the organizer made it.
  const there = await vfs.get<{ origin?: string; autoAlbum?: AutoAlbumMeta }>(READER, group.path, { follow: false }).catch(() => undefined);
  const madeAt = (group.attrs[AUTO_ALBUM] as AutoAlbumMeta | undefined)?.generatedAt;
  if (there?.type !== 'album' || there.attrs.origin !== AUTO_ORIGIN || madeAt === undefined) return undefined;
  if (there.attrs.autoAlbum?.generatedAt === madeAt) return group.path;
  const [record] = await vfs.audit(READER, { nodeId: there.id, op: 'create', limit: 1 });
  return record?.cause !== undefined && (record.attrs?.[AUTO_ALBUM]?.to as AutoAlbumMeta | undefined)?.generatedAt === madeAt ? group.path : undefined;
};

/** Whether the filing pinned the group whose node is `id` (`promote --except`). */
const wasPinned = (decision: Decision, id: string): boolean =>
  decision.trails.get(id)?.done.some((record) => {
    const { from, to } = (record.attrs?.[AUTO_ALBUM] ?? {}) as { from?: Partial<AutoAlbumMeta>; to?: Partial<AutoAlbumMeta> };
    return to?.pinned === true && from?.pinned !== true;
  }) ?? false;

/**
 * Give the group `group`, now at `path`, the links to `back` it lacks, its cover when the filing gave it another, what was chosen
 * about the stacks they are in, and the member key and count of the members it then has, unpinned if the filing
 * pinned it. The key counts each member that joined or left on its own, so one that says a person changed
 * the group still does. The caller holds the category's lock.
 */
const joinGroup = async (undoing: Undoing, group: LeftGroup, path: string, back: LeftGroup['links'], away: LeftGroup['links']): Promise<void> => {
  const { cmd, decision } = undoing;
  const { vfs } = cmd.sys;
  const node = await vfs.get<Record<string, unknown>>(READER, path, { follow: false });
  await withAlbumLock(node.id, async () => {
    const children = await vfs.children(READER, path, { all: true });
    const names = new Set([COVER_LINK_NAME, ...children.map((child) => child.name)]);
    const members = children.filter((child) => child.name !== COVER_LINK_NAME && child.node.props.softlink !== undefined);
    const held = new Set(members.map((child) => child.node.props.softlink!));
    /** The links undos of this filing made in the group, by the record of it. */
    const made = [...decision.trails.values()].flatMap((trail) =>
      trail.type === 'softlink' ? trail.undone.filter((record) => record.op === 'create' && dirname(record.path) === path && basename(record.path) !== COVER_LINK_NAME) : []
    );
    const there = new Map(children.map((child) => [child.node.id, child]));
    // One given back by an undo that was cut off, and taken out since, stays out.
    const removed = new Set(made.filter((record) => !there.has(record.nodeId) && isSettledBy(decision, record)).map((record) => basename(record.path)));
    const joining = back.filter((link) => !held.has(link.target) && !removed.has(link.name));

    const owner = { uid: node.props.uid, gid: node.props.gid };
    const specs = joining.map((link) => {
      const name = freeLinkName(link.name, names);
      names.add(name);
      return linkSpec(name, link.target, owner);
    });
    const cover = children.find((child) => child.name === COVER_LINK_NAME);
    const targets = new Set(back.map((link) => link.target));
    const isShown = (target: string | undefined) => target !== undefined && targets.has(target);
    const own = isShown(group.cover) ? group.cover : cover ? undefined : back[0]?.target;
    // The cover the filing gave it goes for its own; one chosen since stays.
    const isFilings = cover !== undefined && decision.trails.get(cover.node.id)?.done.some((record) => record.op === 'create');
    if (own !== undefined && (!cover || (isFilings && cover.node.props.softlink !== own))) {
      if (cover) await vfs.unlink(cmd.access, `${path}/${COVER_LINK_NAME}`, path, { readlink: true });
      specs.push(linkSpec(COVER_LINK_NAME, own, owner));
    }
    if (specs.length > 0) await vfs.createTree(cmd.access, path, specs);

    // Those an undo that was cut off made and had not counted yet are counted now, one that has left again since too.
    const trail = decision.trails.get(node.id);
    const counted = trail?.undone.findLast((record) => record.op === 'create' || record.attrs?.[AUTO_ALBUM] !== undefined);
    // A group made again was made with its links, and counted them.
    const uncounted = made.filter((record) => counted === undefined || (record.id > counted.id && (counted.op !== 'create' || record.decision !== counted.decision)));
    const idOf = new Map(group.links.map((link) => [link.target, link.id]));
    const joined = new Set(joining.map((link) => link.id));
    for (const record of uncounted) {
      const child = there.get(record.nodeId);
      const target = child ? child.node.props.softlink : (await vfs.audit(READER, { nodeId: record.nodeId, op: 'delete', limit: 1 }))[0]?.props?.softlink?.from;
      const id = idOf.get(target as string);
      if (id !== undefined) joined.add(id);
    }

    const attrs: Record<string, unknown> = {};
    if (!same(MEDIA_STACKS_ATTR, node.attrs[MEDIA_STACKS_ATTR], group.attrs[MEDIA_STACKS_ATTR])) {
      const others = members.map((child) => child.node.props.softlink!).filter((target) => !joined.has(idOf.get(target) ?? ''));
      Object.assign(attrs, await stacksBack(vfs, cmd.access, { ...group, path }, others, back.filter((link) => joined.has(link.id)).map((link) => link.id)));
    }
    const meta = node.attrs[AUTO_ALBUM] as AutoAlbumMeta | undefined;
    if (meta) {
      // A filing cut off before it counted who left: only those that stay away are taken off.
      const isCounted = counted !== undefined || decision.trails.get(group.id)?.done.some((record) => record.attrs?.[AUTO_ALBUM] !== undefined);
      const changing = isCounted ? [...joined] : away.map((link) => link.id);
      const next: AutoAlbumMeta = {
        ...meta,
        ...(isMemberKey(meta.memberKey) ? { memberKey: toggleMembers(meta.memberKey, changing) } : {}),
        memberCount: members.length + joining.length,
      };
      if (wasPinned(decision, group.id) && !(group.attrs[AUTO_ALBUM] as AutoAlbumMeta | undefined)?.pinned) delete next.pinned;
      if (!same(AUTO_ALBUM, next, meta)) attrs[AUTO_ALBUM] = next;
    }
    if (Object.keys(attrs).length > 0) await vfs.update(cmd.access, path, { attrs });
  });
};

/**
 * Take the files of `groups` that are back in staging, and in none of these they were in, out of any other suggested group: the
 * organizer has put them in one of its own when it ran after an undo, or the filing, that was cut off. What is in one a person has
 * made or changed stays there, and so does one an undo gave a group its link to already, which has been moved since. `others`
 * are the files no undo had brought back before this one: one of those that is there was brought by hand.
 * Answers the paths of those that stay in another group, and so go back to none.
 */
export const leaveOtherGroups = async (undoing: Undoing, groups: LeftGroup[], others: Pick<Moved, 'from' | 'to'>[]): Promise<Set<string>> => {
  const { cmd, decision } = undoing;
  const { vfs } = cmd.sys;
  const there = await idsOf(vfs, groups.flatMap((group) => group.links.map((link) => link.target)));
  /** The links an undo gave a group, by name: the groups they were made in. */
  const given = new Map<string, string[]>();
  for (const trail of decision.trails.values()) {
    if (trail.type !== 'softlink') continue;
    for (const record of trail.undone) {
      const { op, path } = record;
      if (op === 'create' && isSettledBy(decision, record)) given.set(basename(path), [...given.get(basename(path)) ?? [], dirname(path)]);
    }
  }
  /** What is in one of its own groups, or was put there by an undo and has been moved since. */
  const placed = new Set(
    groups.flatMap((group) => group.links.filter(({ name }) => given.get(name)?.some((path) => isInPlaceOf(path, group.path))).map((link) => link.target)),
  );
  const paths = await vfs.resolveIdPaths(READER, groups.map((group) => group.id));
  for (const group of groups) {
    for (const path of paths.get(group.id) ?? []) {
      if (dirname(path) !== dirname(group.path)) continue;
      for (const { node } of await vfs.children(READER, path, { all: true })) if (node.props.softlink !== undefined) placed.add(node.props.softlink);
    }
  }
  const byHand = byPath(others);
  const returning = new Map<string, Set<string>>();
  for (const group of groups) {
    const albumsPath = dirname(group.path);
    for (const { target, id } of group.links) {
      if (there.get(target) !== id || placed.has(target)) continue;
      if (!returning.has(albumsPath)) returning.set(albumsPath, new Set());
      returning.get(albumsPath)!.add(target);
    }
  }
  const chosen = new Set<string>();
  for (const [albumsPath, targets] of returning) {
    for (const [path, links] of await groupsLinking(vfs, READER, [...targets], albumsPath)) {
      const { attrs } = await vfs.get<{ autoAlbum?: AutoAlbumMeta }>(READER, path);
      const members = (await vfs.children(READER, path, { all: true })).filter(({ name, node }) => name !== COVER_LINK_NAME && node.props.softlink !== undefined);
      const ids = await idsOf(vfs, members.map((member) => member.node.props.softlink!));
      const isEdited = isUserEdited(attrs, members.map((member) => ids.get(member.node.props.softlink!)));
      for (const target of links.values()) if (isEdited || rootOf(target, byHand) !== undefined) chosen.add(target);
    }
    const leaving = [...targets].filter((target) => !chosen.has(target));
    if (leaving.length > 0) await leaveGroups(vfs, cmd.access, leaving, albumsPath);
  }
  return chosen;
};

/** Give each of `groups` its members back whose files are where they were staged, one that is gone made again of those, but for those `elsewhere`, in a group they were put in since; `at` is where the group that became the album is again. */
export const restoreLeft = async (
  undoing: Undoing,
  groups: LeftGroup[],
  became: { id: string; to: string; at?: string } | undefined,
  elsewhere: ReadonlySet<string>,
): Promise<void> => {
  const { cmd, decision, outcome } = undoing;
  const { vfs } = cmd.sys;
  const deleted = new Set(
    [...decision.trails.values()].flatMap((trail) => trail.type === 'softlink' ? trail.done.filter((record) => record.op === 'delete').map((record) => record.path) : []),
  );
  const there = await idsOf(vfs, groups.flatMap((group) => group.links.map((link) => link.target)));
  const isBack = (link: LeftGroup['links'][number]) => there.get(link.target) === link.id && !elsewhere.has(link.target);
  for (const group of groups) {
    const isBecome = group.id === became?.id;
    const left = isBecome ? group.links : group.links.filter((link) => deleted.has(`${group.path}/${link.name}`));
    const back = left.filter(isBack);
    if (back.length === 0) continue;
    const path = isBecome && became.at !== undefined ? became.at : await findGroup(undoing, group);
    if (path === 'removed') continue;
    if (path !== undefined) {
      await joinGroup(undoing, group, path, back, left.filter((link) => !isBack(link)));
      outcome.groups.push(path);
      continue;
    }
    if (!(await isWhereItSays(vfs, dirname(group.path)))) {
      undoing.changed.add(group.path);
      continue;
    }
    const again = await freePath(vfs, group.path);
    const cover = back.some((link) => link.target === group.cover) ? group.cover! : back[0].target;
    await vfs.createTree(cmd.access, dirname(again), [{
      type: 'album',
      name: basename(again),
      props: group.props,
      attrs: attrsHolding(group, back.map((link) => link.id)),
      children: [...back.map((link) => linkSpec(link.name, link.target, group.props)), linkSpec(COVER_LINK_NAME, cover, group.props)],
    }]);
    outcome.groups.push(again);
  }

  // What else the filing changed on groups: a pin on one that kept every member, and the albums each may belong to.
  const others = [...decision.trails.values()].filter((trail) => trail.type === 'album' && trail.id !== became?.id && trail.done.some((record) => record.op === 'update'));
  const nodes = await vfs.getNodesByIds(READER, others.map((trail) => trail.id));
  const paths = await vfs.resolveIdPaths(READER, others.map((trail) => trail.id));
  for (const trail of others) {
    const node = nodes.get(trail.id);
    const path = paths.get(trail.id)?.find((one) => groups.some((group) => dirname(group.path) === dirname(one)) || parseStagedPath(one) !== undefined);
    if (!node || path === undefined) continue;
    const { changes } = valuesBefore(node, trail, (part, key) => part === 'props' || key === AUTO_ALBUM || key === MEDIA_STACKS_ATTR);
    const meta = node.attrs[AUTO_ALBUM] as AutoAlbumMeta | undefined;
    if (meta?.pinned && wasPinned(decision, trail.id) && !groups.some((group) => group.id === trail.id)) {
      const { pinned: _, ...rest } = meta;
      changes.push({ part: 'attrs', key: AUTO_ALBUM, expected: meta, value: rest });
    }
    if (changes.length > 0) await putBack(vfs, cmd.access, [{ id: node.id, path, changes }]);
  }
};

/**
 * Give the album `id`, and what is still in it, to who had it before an undo of this decision took it back for
 * the caller (`takeBack`), this one or one that was cut off.
 */
const handBack = async (undoing: Undoing, id: string): Promise<void> => {
  const { cmd, decision } = undoing;
  const { vfs } = cmd.sys;
  const had = new Map<string, unknown>();
  for (const record of await readTrail(vfs, { cause: decision.made.id }, decision.made.id)) {
    const uid = record.decision === undefined ? undefined : record.props?.uid;
    if (uid && !had.has(record.nodeId) && uid.to === cmd.access.uid) had.set(record.nodeId, uid.from);
  }
  if (had.size === 0) return;
  const [nodes, paths] = await Promise.all([vfs.getNodesByIds(READER, [...had.keys()]), vfs.resolveIdPaths(READER, [id, ...had.keys()])]);
  const at = paths.get(id)?.[0];
  if (at === undefined || parseStagedPath(at) !== undefined) return;
  const due = [...had].flatMap(([nodeId, uid]) => {
    const path = nodeId === id ? at : paths.get(nodeId)?.find((one) => one.startsWith(`${at}/`));
    return path === undefined || nodes.get(nodeId)?.props.uid !== cmd.access.uid
      ? []
      : [{ id: nodeId, path, changes: [{ part: 'props' as const, key: 'uid', expected: cmd.access.uid, value: uid }] }];
  });
  // The album last, so one cut off here is found again.
  await putBack(vfs, READER, due.filter((each) => each.id !== id));
  await putBack(vfs, READER, due.filter((each) => each.id === id));
};

/** Take the links to library photos the decision made in the folders `folders` of an album out of it, those that are there still. Answers what they led to. */
const dropLinks = async (undoing: Undoing, trails: Trail[], folders: string[]): Promise<string[]> => {
  const { vfs } = undoing.cmd.sys;
  const made = trails.filter(({ type, done }) =>
    type === 'softlink' && done[0].op === 'create' && parseStagedPath(done[0].path) === undefined && !NON_MEMBER_LINK_NAMES.includes(basename(done[0].path))
  );
  if (made.length === 0 || folders.length === 0) return [];
  const ids = made.map((trail) => trail.id);
  const [paths, nodes] = await Promise.all([vfs.resolveIdPaths(READER, ids), vfs.getNodesByIds(READER, ids)]);
  const links = ids.flatMap((id) => {
    const at = paths.get(id)?.find((path) => folders.includes(dirname(path)));
    const target = nodes.get(id)?.props.softlink;
    return at === undefined || target === undefined ? [] : [{ at, target }];
  });
  const settled = await vfs.unlinkMany(undoing.cmd.access, links.map((link) => link.at));
  settled.forEach((outcome, i) => {
    if (outcome.status === 'rejected') undoing.outcome.stayed.push(links[i].at);
  });
  return links.filter((_, i) => settled[i].status === 'fulfilled').map((link) => link.target);
};

/** The album at `path` keeps no cover that shows what is back in staging, or in it no more: `album-cover` gives it another. */
const dropCover = async (undoing: Undoing, path: string, gone: string[]): Promise<void> => {
  const { cmd } = undoing;
  const { vfs } = cmd.sys;
  const cover = await vfs.get(READER, `${path}/${COVER_LINK_NAME}`, { follow: false }).then((node) => node.props.softlink, () => undefined);
  if (cover === undefined || rootOf(cover, new Map(gone.map((each) => [each, each]))) === undefined) return;
  await vfs.unlink(cmd.access, `${path}/${COVER_LINK_NAME}`, path, { readlink: true }).catch(() => undefined);
};

/** `undoByTrail`, holding the locks of the categories its files were staged in; answers the share links to the album that is one no more too (`closed`). */
const undoDecision = async (cmd: Command, user: string, made: AuditRecord): Promise<UndoOutcome & { closed: string[] }> => {
  const { vfs } = cmd.sys;
  const decision = await readDecision(vfs, made, cmd.access);
  const trails = [...decision.trails.values()].filter((trail) => trail.done.length > 0);
  // From one mount to another a file is made and removed, which leaves no move to turn back.
  const isCopied = ({ type, done }: Trail) =>
    (type === 'file' || type === 'directory') &&
    done.some(({ op, path }) => (op === 'delete' && parseStagedPath(path)?.user === user) || (op === 'create' && ![PROFILE_NAME, FILES_DIR].includes(basename(path))));
  if (trails.some(isCopied)) throw new Error('its files went to other storage, from which they are not taken back: move each to where it was staged');

  const undoing: Undoing = {
    cmd: cmd.forDecision(monotonicUlid(), made.id),
    writer: cmd.access,
    decision,
    outcome: { restored: 0, groups: [], stayed: [] },
    changed: new Set(),
  };
  const { access } = undoing.cmd;
  undoing.writer = isAdmin(access) || made.uid === access.uid ? { ...access, admin: true, seesHidden: true } : access;
  /** `path`, or for a caller who does not see it the path it was at `before`. */
  const seen = (path: string, before: string): Promise<string> => vfs.get(cmd.access, path).then(() => path, () => before);

  const left = await leftGroupsOf(vfs, made.nodeId);
  const moved = movedOut(decision, trails, user);
  const { home, due, stayed, at, homeless } = await sortMoved(vfs, moved);
  // An entry is undone once, so each file is to have its place to go to.
  if (homeless !== undefined) throw new Error(`${homeless}, which its files came from, is not there any more: make that folder again first`);
  const became = trails.flatMap((trail) => {
    const move = trail.type === 'album' ? trail.done.find((record) => record.op === 'move' && parseStagedPath(record.fromPath!)?.user === user) : undefined;
    const group = move && left?.groups.find((each) => each.id === trail.id && each.id === left.becomes);
    return move && group ? [{ id: trail.id, to: move.path, group }] : [];
  })[0];
  const albumId = became?.id ?? left?.made ?? trails.find((trail) => trail.type === 'album' && trail.done.some((record) => record.op === 'create'))?.id;
  let albumAt = albumId === undefined ? undefined : (await vfs.resolveIdPaths(READER, [albumId])).get(albumId)?.[0];
  const isStaged = albumAt !== undefined && parseStagedPath(albumAt) !== undefined;
  let groupAt = became && (isStaged ? albumAt! : await freePath(vfs, became.group.path));

  if (albumId !== undefined && albumAt !== undefined && !isStaged && (became || due.length > 0 || await filedByCaller(vfs, access, albumId))) {
    await takeBack(undoing.cmd, albumId, albumAt, { moves: moved, inPlace: new Set(due.map((move) => move.id)), now: at, group: groupAt });
  }
  try {
    const settled = due.length > 0
      ? await vfs.renameMany(
        access,
        due.map(({ id, now, from }) => ({
          from: now,
          to: from,
          guard: (node) => {
            if (node.id !== id) throw new Error(`something else is at ${now} now`);
          },
        })),
        { failIfExists: true },
      )
      : [];
    const refused = settled.find((result) => result.status === 'rejected');
    // With nothing back, the entry is to be undone again once what stands in the way is gone.
    if (refused && home.length === 0 && settled.every((result) => result.status === 'rejected')) throw new Error(`no file could be moved back: ${messageOf(refused.reason)}`);
    settled.forEach((result, i) => {
      if (result.status === 'fulfilled') home.push(due[i]);
      else stayed.push(due[i]);
    });
    undoing.outcome.restored = home.length;
    const into = left?.into !== undefined ? (await vfs.resolveIdPaths(READER, [left.into])).get(left.into)?.[0] : undefined;
    const holders = albumAt !== undefined && !isStaged ? [albumAt, `${albumAt}/${FILES_DIR}`] : albumId === undefined && into !== undefined ? [into] : [];
    const unlinked = await dropLinks(undoing, trails, holders);
    if (unlinked.length > 0) undoing.outcome.unlinked = unlinked.length;
    const elsewhere = await leaveOtherGroups(undoing, left?.groups ?? [], moved.filter((move) => !move.isTurned));
    // The organizer's own group may have had the name, and is gone now.
    if (became && !isStaged) groupAt = await freePath(vfs, became.group.path);

    if (became && groupAt !== undefined && albumAt !== undefined) {
      const links = became.group.links;
      const there = await idsOf(vfs, links.map((link) => link.target));
      const own = new Set(links.map((link) => link.target));
      if (!isStaged) await dropHidden(undoing, became.group, albumAt);
      const isAnyBack = links.some((link) => there.get(link.target) === link.id);
      if (isStaged || (isAnyBack && await isLeftEmpty(undoing.cmd, albumAt, (node) => own.has(node.props.softlink ?? '')))) {
        await becomeGroup(undoing, became.group, albumAt, groupAt);
        undoing.decision = await readDecision(vfs, made, cmd.access);
        albumAt = undefined;
      }
    }
    if (albumAt !== undefined && await deleteIfEmpty(undoing.cmd, albumAt, leaveSeries)) albumAt = undefined;
    if (albumId !== undefined && albumAt === undefined) await forgetFiled(vfs, access, albumId);

    await restoreLeft(undoing, left?.groups ?? [], became && { ...became, at: albumAt === undefined ? groupAt : undefined }, elsewhere);

    // What the filing shared or changed and did not move is still where it was, or somebody has moved it since.
    const filed = byPath(moved);
    const others = trails.filter((trail) =>
      (trail.type === 'file' || trail.type === 'directory') && trail.done[0].op === 'update' && parseStagedPath(trail.done[0].path)?.user === user &&
      rootOf(trail.done[0].path, filed) === undefined
    );
    const roots = home.map(({ id, from }) => ({ id, path: from }));
    const names = others.length > 0 ? await vfs.resolveIdPaths(READER, others.map((trail) => trail.id)) : new Map<string, string[]>();
    /** Those the filing gave no other sharing or owner, as a copy left in staging that it names no more: what they have of that is not the filing's. */
    const unshared: typeof roots = [];
    for (const { id, done } of others) {
      const paths = names.get(id) ?? [];
      if (paths.includes(done[0].path)) (done.some((record) => record.props) ? roots : unshared).push({ id, path: done[0].path });
      else if (paths.length > 0 && done.some((record) => record.props)) stayed.push({ now: paths[0], from: done[0].path });
    }
    const folders = [...new Set(moved.map((move) => dirname(move.to)))];
    const containers = new Set([
      ...(albumId !== undefined ? [albumId] : []),
      ...(left?.into !== undefined ? [left.into] : []),
      ...trails.filter((trail) => trail.type !== 'softlink' && trail.done[0].op === 'create' && basename(trail.done[0].path) !== PROFILE_NAME).map((trail) => trail.id),
      ...(await idsOf(vfs, folders)).values(),
    ]);
    const defaultOwner = await defaultOwnerOf(vfs, access);
    // With what this undo has done by now: leaving a hidden album hides what a folder holds.
    const soFar = await readDecision(vfs, made, cmd.access);
    const sharedOnes = outermost(roots);
    const covered = byPathOf(sharedOnes);
    const alone = unshared.filter((root) => rootOf(root.path, covered) === undefined);
    for (const path of await putBackUnder(vfs, access, undoing.writer, soFar, sharedOnes, [...containers], defaultOwner)) undoing.changed.add(path);
    for (const path of await putBackValues(vfs, undoing.writer, soFar, alone)) undoing.changed.add(path);

    // What stays of a folder that is back lies elsewhere, and keeps what it has.
    for (const each of await movedAway(vfs, trails, home)) stayed.push(each);
    // The links to a hidden file have its access, given by the server as no part of the decision.
    await matchLinkAccess(vfs, [...new Set([...roots.map((root) => root.path), ...(left?.groups ?? []).flatMap((group) => group.links.map((link) => link.target))])]);

    const album = albumId !== undefined ? albumAt : into && (basename(into) === FILES_DIR ? dirname(into) : into);
    if (album !== undefined && home.length + unlinked.length > 0) {
      await dropCover(undoing, album, [...home.map((move) => move.from), ...unlinked]);
      // One the caller may not write keeps its span until its next change.
      await writeAlbumSpan(undoing.cmd, album).catch(() => undefined);
    }
  } finally {
    if (albumId !== undefined) await handBack(undoing, albumId);
  }
  for (const each of stayed) undoing.outcome.stayed.push(await seen(each.now, each.from));
  const closed = albumId === undefined || albumAt !== undefined
    ? []
    : await vfs.query(READER, { types: ['share-link'], where: [{ ref: 'target', op: 'eq', value: albumId }], limit: LINKS_MAX });
  return { ...undoing.outcome, changed: [...undoing.changed].sort(), closed: closed.map((link) => basename(link.absPath)) };
};

/** Those of `roots` that do not lie under another of them. */
const outermost = (roots: { id: string; path: string }[]): { id: string; path: string }[] => {
  const paths = byPathOf(roots);
  return roots.filter(({ path }) => rootOf(dirname(path), paths) === undefined);
};

/** `roots` by path. */
const byPathOf = <T extends { path: string }>(roots: T[]): Map<string, T> => new Map(roots.map((root) => [root.path, root]));

/** What `trails` changed in a folder that is `home` again, and has been moved out of it since: where it is, and where it was. */
const movedAway = async (vfs: Vfs, trails: Trail[], home: Moved[]): Promise<{ now: string; from: string }[]> => {
  const holders = byPath(home);
  const inside = trails.flatMap((trail) => {
    if (trail.type === 'softlink' || trail.done[0].op !== 'update') return [];
    const path = trail.done[0].path;
    const holder = rootOf(path, holders);
    if (!holder || holder.id === trail.id) return [];
    const from = path.startsWith(`${holder.from}/`) ? path : `${holder.from}${path.slice(holder.to.length)}`;
    return [{ id: trail.id, from, folder: holder.from }];
  });
  if (inside.length === 0) return [];
  const paths = await vfs.resolveIdPaths(READER, inside.map((each) => each.id));
  return inside.flatMap(({ id, from, folder }) => {
    const names = paths.get(id) ?? [];
    return names.length === 0 || names.some((name) => name.startsWith(`${folder}/`)) ? [] : [{ now: names[0], from }];
  });
};

/**
 * Undo the filing or promote out of `user`'s staging area whose journal entry the record `made` says was made, by whoever
 * decided it or an administrator; anyone else undoes it as far as their own authority goes:
 *
 * 1. the album it made is taken back for a caller who may only look at it (`takeBack`), or the undo refused with
 *    nothing changed; one that stays is given to its owner again;
 * 2. each file still in the folder it was filed into moves back, with the caller's own authority, and the
 *    links to it follow;
 * 3. the links to library photos the filing made in the album go, and the album made goes when nothing else is
 *    in it: the group that became it is moved back;
 * 4. the suggested groups get the links back whose files are (`restoreLeft`);
 * 5. every other value the filing set on those files and what they hold goes back to what it was (`putBackUnder`).
 *
 * The category's lock is held throughout, so the organizer sees the files back and in no group only after an undo that was cut
 * off; the next takes them out of the group it made of them (`leaveOtherGroups`). Refused when the files went to another mount.
 */
export const undoByTrail = async (cmd: Command, user: string, made: AuditRecord): Promise<UndoOutcome> => {
  const moves = await readTrail(cmd.sys.vfs, { decision: made.decision, op: 'move' });
  const left = await leftGroupsOf(cmd.sys.vfs, made.nodeId);
  const folders = new Set([
    ...moves.filter(({ fromPath }) => parseStagedPath(fromPath!)?.user === user).flatMap(({ fromPath }) => groupsDirOf(fromPath!) ?? []),
    ...(left?.groups ?? []).map((group) => dirname(group.path)),
  ]);
  const { closed, ...outcome } = await withCategoryLocks(folders, () => undoDecision(cmd, user, made));
  // In the caller's shell, where a function of theirs may have the command's name: with no lock held.
  for (const id of closed) await cmd.execute(`share-link remove ${shq(id)}`);
  return outcome;
};
