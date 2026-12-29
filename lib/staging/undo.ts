/**
 * What the ways of undoing a journal entry share, and the undo of a grouping edit by its plan
 * (`StagingUndoPlan`): the suggested groups get their members, names and pins back, and the ones deleted are made
 * again under their own names; an album a decision made goes once nothing is left in it. Undo never
 * pins a group a decision changed: each group's member key is put right for the members it gets
 * back, so the next organizer run treats it as its own.
 */
import type { GroupSnapshot, StagingUndoPlan } from '@archive/staging/api';
import type { ShareLink } from '@ein/api';
import type { Command, Node, NodeChildEntry } from '@ein/client';
import { shq, verifyAccess } from '@ein/client';
import { basename, dirname } from '@std/path';
import { type AutoAlbumMeta, COVER_LINK_NAME, freeLinkName, isMemberKey, linkSpec, memberKeyOf, toggleMembers } from '@archive/staging/auto-album';
import { withAlbumLock } from '@archive/media/album-lock';
import { carryMediaStacks, MEDIA_STACKS_ATTR, mediaStackSource, parseAlbumMediaStacks } from '@archive/media/media-stacks';
import { withCategoryLock } from '@archive/staging/lock';
import { idsAt } from '@archive/staging/nodes-at';
import { contentOf, RELATIONS_DIR } from '@archive/staging/ownership';
import { NEXT_LINK_NAME, NON_MEMBER_LINK_NAMES, PREVIOUS_LINK_NAME } from '@archive/media/types';
import { PROFILE_NAME } from '@archive/media/album-profile';
import { leaveGroups } from '@archive/staging/membership';

type Vfs = Command['sys']['vfs'];
type Access = Command['access'];

/**
 * What undoing one entry did: files back, groups given back their members, and the files (or batches) that stayed.
 * By the audit trail (`undoByTrail`, `undoDiscard`) also what was changed since and so stays as it is (`changed`), and
 * how many library photos were taken out of the album again (`unlinked`).
 */
export type UndoOutcome = { restored: number; groups: string[]; stayed: string[]; changed?: string[]; unlinked?: number };

/** Where each of `ids` is now, its first path; an id that resolves nowhere is absent. */
export const whereNow = async (vfs: Vfs, access: Access, ids: string[]): Promise<Map<string, string>> => {
  const paths = ids.length > 0 ? await vfs.resolveIdPaths(access, [...new Set(ids)]) : new Map<string, string[]>();
  return new Map([...paths].flatMap(([id, at]) => at[0] ? [[id, at[0]] as [string, string]] : []));
};

const FILES_DIR = 'files';

/** A snapshot's attrs with its member key put right for `ids`, the members it now has: never a key that would pin it. */
export const attrsFor = (attrs: Record<string, unknown>, ids: string[]): Record<string, unknown> => {
  const meta = attrs.autoAlbum as AutoAlbumMeta | undefined;
  if (!meta) return attrs;
  return { ...attrs, autoAlbum: { ...meta, ...(isMemberKey(meta.memberKey) ? { memberKey: memberKeyOf(ids) } : {}), memberCount: ids.length } };
};

/**
 * The stacks attr a group gets back with the photos `joining` (their ids): what a person had chosen
 * in the snapshot about them, and about the photos of their stacks that stayed in the group
 * (`members`, the paths of its other photos). Empty when that is nothing. The caller holds the
 * group's album lock.
 */
export const stacksBack = async (vfs: Vfs, access: Access, snapshot: GroupSnapshot, members: string[], joining: string[]): Promise<Record<string, unknown>> => {
  if (joining.length === 0 || !mediaStackSource(snapshot.attrs, [])) return {};
  const held = [...joining, ...(await idsAt(vfs, access, members)).values()];
  const source = mediaStackSource(snapshot.attrs, held)!;
  const back = new Set(joining);
  const broken = source.stacks.groups.filter((group) => group.memberIds.some((id) => back.has(id)));
  const returning = new Set([...joining, ...broken.flatMap((group) => group.memberIds.filter((id) => source.held.has(id)))]);
  const node = await vfs.get<Record<string, unknown>>(access, snapshot.path, { follow: false });
  const stacks = carryMediaStacks(parseAlbumMediaStacks(node.attrs[MEDIA_STACKS_ATTR]), [source], returning);
  return stacks ? { [MEDIA_STACKS_ATTR]: stacks } : {};
};

/**
 * Give the groups of `snapshots` back the member links a decision took, for each file now at its
 * staged path again (`now`, by id). A group still there gets its links back, its member key
 * XOR-ed with theirs, its pin as it was, its cover back when it lost it, and what a person had
 * chosen about the stacks they were in; one deleted is made again from its snapshot. Answers the
 * groups given anything back.
 */
export const restoreGroups = async (vfs: Vfs, access: Access, snapshots: GroupSnapshot[], now: Map<string, string>): Promise<string[]> => {
  const restored: string[] = [];
  for (const snapshot of snapshots) {
    const back = snapshot.links.filter((link) => now.get(link.id) === link.target);
    if (back.length === 0) continue;
    const cover = snapshot.cover !== undefined && back.some((link) => link.target === snapshot.cover) ? snapshot.cover : undefined;
    const existing = await vfs.get<{ autoAlbum?: AutoAlbumMeta }>(access, snapshot.path, { follow: false }).catch(() => undefined);

    if (!existing) {
      await vfs.createTree(access, dirname(snapshot.path), [{
        type: 'album',
        name: basename(snapshot.path),
        props: snapshot.props,
        attrs: attrsFor(snapshot.attrs, back.map((link) => link.id)),
        children: [
          ...back.map((link) => linkSpec(link.name, link.target, snapshot.props)),
          ...(cover !== undefined ? [linkSpec(COVER_LINK_NAME, cover, snapshot.props)] : []),
        ],
      }]);
      restored.push(snapshot.path);
      continue;
    }

    const children = await vfs.children(access, snapshot.path);
    const names = new Set(children.map((child) => child.name));
    const held = new Set(children.filter((child) => child.name !== COVER_LINK_NAME).map((child) => child.node.props.softlink));
    const joining = back.filter((link) => !held.has(link.target));
    const owner = { uid: existing.props.uid, gid: existing.props.gid };
    const specs = joining.map((link) => {
      const name = freeLinkName(link.name, names);
      names.add(name);
      return linkSpec(name, link.target, owner);
    });
    // The cover it lost was given to another member; it shows its own again.
    if (cover !== undefined) {
      if (names.has(COVER_LINK_NAME)) await vfs.unlink(access, `${snapshot.path}/${COVER_LINK_NAME}`, snapshot.path, { readlink: true });
      specs.push(linkSpec(COVER_LINK_NAME, cover, owner));
    }
    const meta = existing.attrs.autoAlbum;
    const before = (snapshot.attrs.autoAlbum as AutoAlbumMeta | undefined)?.pinned;
    const members = [...held].filter((target) => target !== undefined);
    await withAlbumLock(existing.id, async () => {
      if (specs.length > 0) await vfs.createTree(access, snapshot.path, specs);
      const attrs = await stacksBack(vfs, access, snapshot, members, joining.map((link) => link.id));
      if (meta) {
        const memberKey = isMemberKey(meta.memberKey) ? toggleMembers(meta.memberKey, joining.map((link) => link.id)) : meta.memberKey;
        const autoAlbum: AutoAlbumMeta = { ...meta, memberKey, memberCount: (meta.memberCount ?? 0) + joining.length };
        if (before) autoAlbum.pinned = true;
        else delete autoAlbum.pinned;
        attrs.autoAlbum = autoAlbum;
      }
      if (Object.keys(attrs).length > 0) await vfs.update(access, snapshot.path, { attrs });
    });
    restored.push(snapshot.path);
  }
  return restored;
};

/**
 * Whether the album at `path` holds nothing but an empty `files/`, its cover, its series links and
 * the links to its relations, which the caller may take off, and what `isPassedOver` says.
 */
const emptyAlbum = async (vfs: Vfs, access: Access, path: string, isPassedOver: (node: Node) => boolean): Promise<boolean> => {
  const children = await vfs.children(access, path);
  // What is closed to the caller is in it all the same.
  if (children.length !== await vfs.childCount(access, path, { all: true })) return false;
  for (const child of children) {
    if (isPassedOver(child.node)) continue;
    if (isAlbumsOwn(child)) continue;
    if (child.name === FILES_DIR && child.node.type === 'directory' && (await vfs.childCount(access, `${path}/files`, { all: true })) === 0) continue;
    if (
      child.name === RELATIONS_DIR && child.node.type === 'directory' && verifyAccess(access, child.node.props, 'w') &&
      (await vfs.children(access, `${path}/${RELATIONS_DIR}`)).every((link) => link.node.props.softlink !== undefined)
    ) continue;
    return false;
  }
  return true;
};

/**
 * Take the album at `path` out of its series, on its neighbours too, before it stops being a library album. A neighbour's
 * link to it, which would lead nowhere, the server takes off when the caller may not.
 */
export const leaveSeries = async (cmd: Command, path: string): Promise<void> => {
  const { vfs } = cmd.sys;
  const linkAt = (at: string) => vfs.get(cmd.access, at, { follow: false }).then((node) => node.props.softlink, () => undefined);
  for (const [name, opposite] of [[PREVIOUS_LINK_NAME, NEXT_LINK_NAME], [NEXT_LINK_NAME, PREVIOUS_LINK_NAME]]) {
    const neighbour = await linkAt(`${path}/${name}`);
    if (neighbour === undefined) continue;
    // The neighbour's first: only by the album's own is that found again after a stop.
    if (await linkAt(`${neighbour}/${opposite}`) === path) {
      await vfs.unlink({ ...cmd.access, admin: true }, `${neighbour}/${opposite}`, neighbour, { follow: false });
    }
    await vfs.unlink(cmd.access, `${path}/${name}`, path, { readlink: true });
  }
};

/**
 * Take off the album at `path` what only a library album has: its place in a series, and its share links as far as the caller may. The
 * share links' commands run in the caller's shell, where a function of theirs may have the same name, so the caller of this holds no lock.
 */
export const leaveLibrary = async (cmd: Command, path: string): Promise<void> => {
  await leaveSeries(cmd, path);
  const listed = await cmd.execute(`JSON_OUTPUT=1 share-link list ${shq(path)}`);
  if (listed.code !== 0) return;
  for (const link of JSON.parse(listed.stdout) as ShareLink[]) await cmd.execute(`share-link remove ${shq(link.id)}`);
};

/** Whether `child` of an album is one of the links an album has for itself, or its profile. */
const isAlbumsOwn = ({ name, node }: NodeChildEntry): boolean => (NON_MEMBER_LINK_NAMES.includes(name) && node.props.softlink !== undefined) || name === PROFILE_NAME;

/**
 * Take out of the album at `path` its cover link as a link, its profile, its empty `files/` and the links to its relations, but for what
 * `isKept` says. Throws, with nothing taken out, when it holds anything else: that was put there since it was looked at.
 */
export const clearAlbum = async (vfs: Vfs, access: Access, path: string, isKept: (child: NodeChildEntry) => boolean = () => false): Promise<void> => {
  const children = (await vfs.children(access, path)).filter((child) => !isKept(child));
  const relations = `${path}/${RELATIONS_DIR}`;
  const isFolder = ({ name, node }: NodeChildEntry) => node.type === 'directory' && node.props.softlink === undefined && (name === FILES_DIR || name === RELATIONS_DIR);
  const links = children.some((child) => isFolder(child) && child.name === RELATIONS_DIR) ? await vfs.children(access, relations) : [];
  if (!children.every((child) => isAlbumsOwn(child) || isFolder(child)) || links.some((link) => link.node.props.softlink === undefined)) {
    throw new Error(`something was put in ${path} meanwhile`);
  }
  const drop = (child: NodeChildEntry) => vfs.unlink(access, `${path}/${child.name}`, path, { readlink: true });
  // First what may hold something by now, which is refused.
  for (const child of children) if (isFolder(child) && child.name === FILES_DIR) await drop(child);
  for (const link of links) await vfs.unlink(access, `${relations}/${link.name}`, relations, { readlink: true });
  for (const child of children) if (!isFolder(child) || child.name !== FILES_DIR) await drop(child);
};

/**
 * Whether the caller may take away the library album at `path`: nothing is left in it (`emptyAlbum`) but what
 * `isPassedOver` says, nor anything who made it put there.
 */
export const isLeftEmpty = async (cmd: Command, path: string, isPassedOver: (node: Node) => boolean = () => false): Promise<boolean> => {
  const { vfs } = cmd.sys;
  const album = await vfs.get(cmd.access, path, { follow: false });
  if (!verifyAccess(cmd.access, album.props, 'w')) return false;
  const content = await contentOf(vfs, album.id);
  if ((await vfs.children(cmd.access, path)).some(({ node }) => content.has(node.id))) return false;
  return await emptyAlbum(vfs, cmd.access, path, isPassedOver);
};

/** Delete the library album at `path` when nothing is left in it (`isLeftEmpty`), once `leave` has taken off what it has as one. Answers whether it went. */
export const deleteIfEmpty = async (cmd: Command, path: string, leave = leaveLibrary): Promise<boolean> => {
  const { vfs } = cmd.sys;
  if (!(await isLeftEmpty(cmd, path))) return false;
  await leave(cmd, path);
  await clearAlbum(vfs, cmd.access, path);
  await vfs.unlink(cmd.access, path, dirname(path), { follow: false });
  return true;
};

/**
 * Undo a grouping edit, holding the category's lock: every member the changed groups had that is
 * still where it was, and is not in its own group now, leaves whatever group holds it (one the
 * edit made is then empty, and goes), and each group gets back its own (`restoreGroups`), one the
 * edit deleted made again. Each group then has its name, pin and name lock as they were.
 */
export const undoGroups = (cmd: Command, plan: Extract<StagingUndoPlan, { kind: 'groups' }>): Promise<UndoOutcome> =>
  withCategoryLock(plan.albums, async () => {
    const { vfs } = cmd.sys;
    const now = await whereNow(vfs, cmd.access, plan.groups.flatMap((group) => group.links.map((link) => link.id)));
    const listings = await vfs.childrenMany(cmd.access, plan.groups.map((group) => group.path), { follow: false });
    const home = new Set(plan.groups.flatMap((group, i) => {
      const listing = listings[i];
      const held = new Set(listing.status === 'fulfilled' ? listing.value.filter((child) => child.name !== COVER_LINK_NAME).map((child) => child.node.props.softlink) : []);
      return group.links.filter((link) => held.has(link.target)).map((link) => link.target);
    }));
    const back = [...new Set(plan.groups.flatMap((group) => group.links.filter((link) => now.get(link.id) === link.target).map((link) => link.target)))];
    const leaving = back.filter((target) => !home.has(target));
    if (leaving.length > 0) await leaveGroups(vfs, cmd.access, leaving, plan.albums);
    const groups = await restoreGroups(vfs, cmd.access, plan.groups, now);
    for (const snapshot of plan.groups) {
      const node = await vfs.get<{ name?: string; autoAlbum?: AutoAlbumMeta }>(cmd.access, snapshot.path, { follow: false }).catch(() => undefined);
      const was = snapshot.attrs.autoAlbum as AutoAlbumMeta | undefined;
      if (!node?.attrs.autoAlbum || !was) continue;
      const autoAlbum: AutoAlbumMeta = { ...node.attrs.autoAlbum };
      for (const field of ['pinned', 'nameLocked', 'generatedName'] as const) {
        if (was[field] === undefined) delete autoAlbum[field];
        else (autoAlbum as Record<string, unknown>)[field] = was[field];
      }
      await vfs.update(cmd.access, snapshot.path, { attrs: { name: snapshot.attrs.name ?? null, autoAlbum } });
      if (!groups.includes(snapshot.path)) groups.push(snapshot.path);
    }
    return { restored: back.length, groups, stayed: [] };
  });
