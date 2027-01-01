/**
 * What a merge takes from one person to another besides faces, voices, relations and links: what lies in
 * their folders, their homes and their cover.
 *
 * All of it is read, and every right to it checked, before anything is changed (`planHoldings`), so a
 * merge that is refused has moved nothing. It is read as the administrator, since removing a person
 * removes what the caller may not read as well: that moves too, and is not counted. Whoever may take
 * something out of its folder and put it in the other may move it, whoever wrote it.
 *
 * It moves as the administrator, so never by a path: a folder can be replaced by a link to another once
 * it has been checked. Each write names the very nodes the rights were checked on.
 */
import { isHiddenMode, matchLinkAccess, type NodeEntry, verifyAccess } from '@ein/client';
import { COVER_LINK_NAME } from '@ein/paths';
import { reachingAll } from '@archive/rename';
import { freeName } from '@archive/sources';
import { basename, dirname } from '@std/path';
import { PERSON_FILES_DIR } from './files.ts';
import { type Access, type RelationAttrs, relationEntries, type RelationEntry, removeRelationPair, type Vfs } from './genealogy.ts';
import { HOMES_DIR, isSaidBy, spanText } from './residence.ts';

export const EVENTS_DIR = 'events';
/** The logs of what is measured of a person, one a series. */
export const MEASUREMENTS_DIR = 'measurements';
export const COMMENTS_DIR = 'comments';

/** The folders whose entries move as they are. */
const FOLDERS = [EVENTS_DIR, PERSON_FILES_DIR, MEASUREMENTS_DIR, COMMENTS_DIR] as const;

/** The mode bit of a folder whose entries only their owner, or its own, takes out of it. */
const MODE_STICKY = 0o1000;

type Node = Awaited<ReturnType<Vfs['get']>>;
type Entry = Awaited<ReturnType<Vfs['children']>>[number];
/** A node with where it was found, which goes on naming it whatever takes its path. */
type Place = { at: NodeEntry; node: Node };

type HoldingsPlan = {
  from: Place;
  to: Place;
  /** The entries to move of each folder, and the destination's folder when it has one. */
  folders: { dir: string; src: Place; dst?: Place; entries: Entry[] }[];
  /** The homes to move, and those to take away, which the destination has or is not to get. */
  homes: { moving: Entry[]; gone: RelationEntry[]; src?: Place; dst?: Place };
  cover?: Node;
  /** How many of each the caller may see. */
  counts: { events: number; files: number; measurements: number; comments: number; homes: number };
  /** What the destination cannot take, which is a reason to refuse: `<child> (<why>)`. */
  untaken: string[];
  /** Whether the source has a cover the destination does not take, having its own or being closed to the caller. */
  coverLeft: boolean;
};

const mayWrite = (access: Access, { props }: Node): boolean => verifyAccess(access, props, 'w') && verifyAccess(access, props, 'x');
const mayRead = (access: Access, { props }: Node): boolean => verifyAccess(access, props, 'r');
/** Whether `node` is hidden from the caller, who may then neither move nor remove it. A link that is hidden holds nothing. */
const isKeptFrom = (access: Access, { props }: Node): boolean => !props.softlink && isHiddenMode(props.mode) && access.seesHidden !== true;

/** Whether the caller may take `node` out of `folder`, which they may write. A folder is moved only by who may write it. */
const mayTake = (access: Access, folder: Node, node: Node): boolean => {
  const writes = verifyAccess(access, node.props, 'w');
  if (node.type === 'directory' && !writes) return false;
  if (!(folder.props.mode & MODE_STICKY) || access.admin === true) return true;
  return [folder.props.uid, node.props.uid].includes(access.uid) || (writes && !(node.props.mode & MODE_STICKY));
};

const place = async (vfs: Vfs, access: Access, path: string): Promise<Place> => {
  const at = await vfs.resolveEntry(access, path, { follow: false });
  return { at, node: await vfs.get(access, at, { follow: false }) };
};

const placeIfThere = async (vfs: Vfs, access: Access, path: string): Promise<Place | undefined> =>
  await vfs.exists(access, path, { follow: false }) ? await place(vfs, access, path) : undefined;

/** Whether what is at `path` holds, at any depth, something hidden from the caller. */
const holdsHidden = async (vfs: Vfs, access: Access, path: string): Promise<boolean> => {
  if (access.seesHidden === true) return false;
  const keeper = reachingAll(access);
  for (const { name, node, childCount } of await vfs.children(keeper, path, { follow: false })) {
    if (isKeptFrom(access, node) || (childCount && !node.props.softlink && await holdsHidden(vfs, access, `${path}/${name}`))) return true;
  }
  return false;
};

/**
 * What of the person at `fromPath` goes to the one at `toPath`; `keepsSource` when the first is not
 * removed after it. Throws for what the caller may not take from the source, or, when it is to be
 * removed, for what will not let it be.
 */
export const planHoldings = async (vfs: Vfs, access: Access, fromPath: string, toPath: string, keepsSource: boolean): Promise<HoldingsPlan> => {
  const keeper = reachingAll(access);
  const [from, to] = [await place(vfs, keeper, fromPath), await place(vfs, keeper, toPath)];
  const plan: HoldingsPlan = {
    from,
    to,
    folders: [],
    homes: { moving: [], gone: [] },
    counts: { events: 0, files: 0, measurements: 0, comments: 0, homes: 0 },
    untaken: [],
    coverLeft: false,
  };
  const closed = `you may not write in that of ${basename(toPath)}`;

  if (!keepsSource) {
    const { node: folder } = await place(vfs, keeper, dirname(fromPath));
    const held = await vfs.children(keeper, from.at, { follow: false });
    if (!mayWrite(access, folder) || !mayTake(access, folder, from.node) || (held.length > 0 && !mayWrite(access, from.node))) {
      throw new Error(`${fromPath}: you may not remove it`);
    }
    for (const { name, node, childCount } of held) {
      // The folders a merge moves are looked into one by one below.
      const looked = name === HOMES_DIR || (FOLDERS as readonly string[]).includes(name);
      if (isKeptFrom(access, node) || (!looked && childCount && !node.props.softlink && await holdsHidden(vfs, access, `${fromPath}/${name}`))) {
        throw new Error(`${fromPath}: holds something hidden`);
      }
    }
  }

  /** What of the folder `dir` moves, and why the destination's does not take it, if it does not. */
  const look = async (dir: string) => {
    const path = `${fromPath}/${dir}`;
    const src = await placeIfThere(vfs, keeper, path);
    if (!src || (keepsSource && isKeptFrom(access, src.node))) return undefined;
    // A link to a folder holds nothing of the person's.
    if (src.node.props.softlink) return { src, entries: [], refused: 'a link to another folder' };
    const entries: Entry[] = [];
    for (const entry of await vfs.children(keeper, src.at, { follow: false })) {
      const hidden = isKeptFrom(access, entry.node) || (!!entry.childCount && !entry.node.props.softlink && await holdsHidden(vfs, access, `${path}/${entry.name}`));
      if (!hidden) entries.push(entry);
      // It stays with a source that stays; one to be removed cannot be.
      else if (!keepsSource) throw new Error(`${path}: holds something hidden`);
    }
    if (entries.length === 0) return undefined;
    if (!mayWrite(access, src.node) || entries.some(({ node }) => !mayTake(access, src.node, node))) throw new Error(`${path}: you may not move all it holds`);
    const dst = await placeIfThere(vfs, keeper, `${toPath}/${dir}`);
    const refused = dst?.node.props.softlink ? `that of ${basename(toPath)} is a link to another folder` : mayWrite(access, (dst ?? to).node) ? undefined : closed;
    return { src, dst, entries, refused };
  };

  for (const dir of FOLDERS) {
    const found = await look(dir);
    if (!found) continue;
    const { refused, ...folder } = found;
    if (refused) {
      plan.untaken.push(`${dir} (${refused})`);
      continue;
    }
    plan.folders.push({ dir, ...folder });
    plan.counts[dir] = folder.entries.filter(({ node }) => mayRead(access, node)).length;
  }

  const homes = await look(HOMES_DIR);
  if (homes?.src.node.props.softlink) plan.untaken.push(`${HOMES_DIR} (${homes.refused})`);
  else if (homes) {
    Object.assign(plan.homes, { src: homes.src, dst: homes.dst });
    const own = homes.dst && !homes.dst.node.props.softlink ? await vfs.children<RelationAttrs>(keeper, homes.dst.at, { follow: false }) : [];
    const held = new Map(own.map((entry) => {
      const [home] = relationEntries(`${toPath}/${HOMES_DIR}`, [entry]);
      return [home.target, { ...home, seen: mayRead(access, homes.dst!.node) && mayRead(access, entry.node) }];
    }));
    for (const entry of homes.entries) {
      const [home] = relationEntries(`${fromPath}/${HOMES_DIR}`, [entry]);
      const other = held.get(home.target);
      const seen = mayRead(access, entry.node);
      if (home.target && other && isSaidBy(home, other)) {
        plan.homes.gone.push(home);
        continue;
      }
      if (home.target && !other && !homes.refused) {
        plan.homes.moving.push(entry);
        if (seen) plan.counts.homes++;
        continue;
      }
      // A home goes with a source that goes; one that stays keeps it.
      if (!keepsSource && home.target) plan.homes.gone.push(home);
      const why = !home.target ? 'not a home' : !other ? homes.refused : `${spanText(home)}, where ${basename(toPath)} has ${other.seen ? spanText(other) : 'other dates'}`;
      plan.untaken.push(seen ? `${HOMES_DIR}/${home.name} (${why})` : `a home you may not see (${other ? `${basename(toPath)} has it with other dates` : homes.refused})`);
    }
  }

  // A source that is kept needs its cover, which shows one of the faces that stay or is picked again.
  const cover = keepsSource ? undefined : await placeIfThere(vfs, keeper, `${fromPath}/${COVER_LINK_NAME}`);
  if (cover) {
    if (mayWrite(access, to.node) && !await vfs.exists(keeper, `${toPath}/${COVER_LINK_NAME}`, { follow: false })) plan.cover = cover.node;
    else plan.coverLeft = true;
  }
  return plan;
};

/** Refuses a write to any node but `id`, which was the one looked at. */
const only = (id: string) => (node: Node): void => {
  if (node.id !== id) throw new Error('it was changed while it was being merged');
};

/** Move the child `name` of `src`, which is `node`, to `dst` as `newName`, the links to it following. Answers it there. */
const moveChild = async (vfs: Vfs, access: Access, src: Place, name: string, node: Node, dst: Place, newName: string): Promise<Node> => {
  const [moved] = await vfs.renameMany(access, [{ fromParent: src.at, fromName: name, toParent: dst.at, toName: newName, guard: only(node.id) }], { failIfExists: true });
  if (moved.status === 'rejected') throw moved.reason;
  return moved.value.node;
};

const change = async (vfs: Vfs, access: Access, edit: Parameters<Vfs['updateEach']>[1][number]): Promise<void> => {
  const [written] = await vfs.updateEach(access, [{ ...edit, follow: false }]);
  if (written.status === 'rejected') throw written.reason;
};

/** The folder `dir` of the person `to`, made with the access of `like`, the source's, when there is none. */
const makeLike = async (vfs: Vfs, keeper: Access, to: Place, dir: string, like: Place): Promise<Place> => {
  const { uid, gid, mode, acl } = like.node.props;
  const node = await vfs.create(keeper, 'directory', to.at, dir, { props: { uid, gid, mode, acl: acl ?? [] } });
  const [vfsAbsPath, absPath] = [to.at.vfsAbsPath, to.at.absPath].map((path) => `${path}/${dir}`);
  return { at: { ...to.at, id: node.id, vfsAbsPath, absPath }, node };
};

/** The names taken in `folder`, of what the caller may not see too. */
const namesIn = async (vfs: Vfs, keeper: Access, folder: Place): Promise<Set<string>> =>
  new Set(((await vfs.getChildLinksByIds(keeper, [folder.at.id])).get(folder.at.id) ?? []).map((link) => link.name));

/**
 * Make the residence whose link `entry` is, of the person `from`, one of the person `to`, with all the
 * link carries: the person's half moves, and the location's half, when it is the other half of this
 * pair, is re-pointed and named after `to`.
 */
const moveResidence = async (vfs: Vfs, keeper: Access, { from, to }: HoldingsPlan, entry: Entry, src: Place, dst: Place): Promise<void> => {
  const name = freeName(entry.name, await namesIn(vfs, keeper, dst));
  const link = `${dst.at.absPath}/${name}`;
  // The location's half names the moved link from here on.
  const moved = await moveChild(vfs, keeper, src, entry.name, entry.node, dst, name);

  const peerLink = (moved.attrs as RelationAttrs).relation?.peerLink;
  const peer = peerLink ? await placeIfThere(vfs, keeper, peerLink) : undefined;
  if (!peerLink || !peer) return;
  const isPeer = ({ props, attrs }: Node): boolean => props.softlink === from.at.absPath && (attrs as RelationAttrs).relation?.peerLink === link;
  if (!isPeer(peer.node)) return;
  await change(vfs, keeper, {
    ref: peer.at,
    props: { softlink: to.at.absPath },
    guard: (node) => {
      if (!isPeer(node)) throw new Error(`${peerLink}: changed while it was being merged`);
    },
  });
  const resident = basename(to.at.absPath);
  if (basename(peerLink) !== resident) {
    const residents = await place(vfs, keeper, dirname(peerLink));
    await moveChild(vfs, keeper, residents, basename(peerLink), peer.node, residents, freeName(resident, await namesIn(vfs, keeper, residents)));
  }
  await matchLinkAccess(vfs, [to.at.absPath]);
};

/** The entry of `uid` in the access list of `node`. */
const entryOf = ({ props }: Node, uid: number) => props.acl?.find((entry) => entry.uid === uid);

/**
 * Give the owner of the person a comment is now on the entry the owner of the one it was on has, with
 * which the access they give the person reaches it. A comment without one, or that the caller
 * may not read, is as closed as before.
 */
const handOver = async (vfs: Vfs, access: Access, { from, to }: HoldingsPlan, at: NodeEntry, comment: Node): Promise<void> => {
  const owner = to.node.props.uid;
  const had = entryOf(comment, from.node.props.uid);
  const isComment = comment.type === 'file' && comment.props.tier === 'db';
  if (!isComment || !had || !mayRead(access, comment) || owner === comment.props.uid || entryOf(comment, owner)) return;
  const accessOf = ({ props }: Node): string => JSON.stringify([props.uid, props.gid, props.mode, props.acl ?? []]);
  await change(vfs, reachingAll(access), {
    ref: at,
    props: { acl: [...comment.props.acl ?? [], { uid: owner, mode: had.mode }] },
    guard: (node) => {
      if (node.id !== comment.id || accessOf(node) !== accessOf(comment)) throw new Error('its access was changed');
    },
    // Its writer closed it in the meantime: it stays as they left it.
  }).catch(() => {});
};

/** Move what `plan` says, each under its own name or the first free one. */
export const moveHoldings = async (vfs: Vfs, access: Access, plan: HoldingsPlan): Promise<void> => {
  const { from, to, folders, homes, cover } = plan;
  const keeper = reachingAll(access);
  for (const { dir, src, dst: there, entries } of folders) {
    const dst = there ?? await makeLike(vfs, keeper, to, dir, src);
    const taken = await namesIn(vfs, keeper, dst);
    for (const { name, node } of entries) {
      const free = freeName(name, taken);
      taken.add(free);
      // A folder moves as the caller, which refuses one that holds what is hidden from them.
      const moved = await moveChild(vfs, node.type === 'directory' ? access : keeper, src, name, node, dst, free);
      if (dir === COMMENTS_DIR) {
        await handOver(vfs, access, plan, { ...dst.at, id: node.id, vfsAbsPath: `${dst.at.vfsAbsPath}/${free}`, absPath: `${dst.at.absPath}/${free}` }, moved);
      }
    }
  }

  if (homes.src && homes.moving.length > 0) {
    const dst = homes.dst ?? await makeLike(vfs, keeper, to, HOMES_DIR, homes.src);
    for (const entry of homes.moving) await moveResidence(vfs, keeper, plan, entry, homes.src, dst);
  }
  for (const home of homes.gone) await removeRelationPair(vfs, access, home.linkPath).catch(() => {});

  if (cover) await moveChild(vfs, keeper, from, COVER_LINK_NAME, cover, to, COVER_LINK_NAME);
};
