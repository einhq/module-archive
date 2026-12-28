/**
 * Which photos the links in a stack folder may name.
 *
 * A softlink names its target's path to whoever lists the folder it is in, and a photo's stack folder
 * is listed by whoever reads the photo. So a stacked photo is linked from its front only when everyone
 * the front is open to may read it, on the path the link names: a photo its owner keeps to themselves,
 * and one in an album others do not get into, is left out.
 *
 * Judged from the access the nodes have, so it asks nothing about who has signed in. A group is
 * let in only where that group, or everyone, is: who its members are changes without the photos being
 * touched. An account is let in by the groups it is in as well.
 */

import { accessOfUser, ADMIN_ACCESS, isHiddenMode, isLinkUid, isVisitor, type Node, NodeError, type NodeVFS } from '@ein/client';
import type { UserAttrs } from '@ein/client';
import { STACK_DIR } from '@archive/media/media-stacks';
import { USERS_PATH } from '@ein/paths';

/** Groups judged at once. */
const CONCURRENCY = 16;

const READ = 0o4;
const PASS = 0o1;

const ANYONE = '*';
const SEES_HIDDEN = 'h';

/** Whom one node on a path lets through, any one of them: `*` anyone, `u:N` a user, `g:N` a group's members, `h` whoever sees hidden nodes. */
type Grantees = ReadonlySet<string>;

/** A stack: its front and the album it is one of, by id, and the paths of the photos folded under the front. */
type StackLinks = { frontId: string; albumId: string; targets: readonly string[] };

type Props = Node['props'];

/** Whom `props` grants any of `bits`, besides the administrator. */
const grantedBy = ({ mode, uid, gid, acl }: Props, bits: number): Grantees => {
  if (mode & bits) return new Set([ANYONE]);
  return new Set([
    ...((mode >> 6) & bits ? [`u:${uid}`] : []),
    ...((mode >> 3) & bits ? [`g:${gid}`] : []),
    ...(acl ?? []).filter((entry) => entry.mode & bits).flatMap((entry) => [
      ...(entry.uid !== undefined ? [`u:${entry.uid}`] : []),
      ...(entry.gid !== undefined ? [`g:${entry.gid}`] : []),
    ]),
  ]);
};

/** `/a/b/c` → `/`, `/a`, `/a/b`, `/a/b/c`. */
const pathsDown = (path: string): string[] => {
  const parts = path.split('/').filter(Boolean);
  return ['/', ...parts.map((_, i) => `/${parts.slice(0, i + 1).join('/')}`)];
};

/**
 * For each of `stacks`, those of its targets that everyone who may list its folder in the front, or would
 * be let to by the front's own access, may read, by every path the front has. `known` holds nodes the caller has read, by path; the others are read as the
 * administrator. A target that is not there is left out.
 */
export const linkableTargets = async (vfs: NodeVFS, stacks: readonly StackLinks[], known: ReadonlyMap<string, Pick<Node, 'props'>> = new Map()): Promise<Set<string>[]> => {
  const frontPaths = stacks.length > 0 ? await vfs.resolveIdPaths(ADMIN_ACCESS, [...new Set(stacks.map(({ frontId }) => frontId))]) : new Map<string, string[]>();

  const nodes = new Map<string, Promise<Pick<Node, 'props'> | undefined>>();
  const nodeAt = (path: string) => {
    let node = nodes.get(path);
    if (!node) {
      const held = known.get(path);
      node = held ? Promise.resolve(held) : vfs.get(ADMIN_ACCESS, path).catch((error) => {
        // The tree's own answer, a link in a loop too; a store that fails is no answer.
        if (error instanceof NodeError) return undefined;
        throw error;
      });
      nodes.set(path, node);
    }
    return node;
  };

  /** What someone has to pass to be granted any of `bits` at `path`: one of each set. Undefined when it is not there. */
  const wayTo = async (path: string, bits: number): Promise<Grantees[] | undefined> => {
    const way = await Promise.all(pathsDown(path).map(nodeAt));
    const sets: Grantees[] = [];
    for (const [i, node] of way.entries()) {
      if (!node) return undefined;
      sets.push(grantedBy(node.props, i === way.length - 1 ? bits : PASS));
      if (isHiddenMode(node.props.mode)) sets.push(new Set([SEES_HIDDEN]));
    }
    return sets.filter((set) => !set.has(ANYONE));
  };

  let accounts: Promise<Map<number, string>> | undefined;
  const namesByUid = () =>
    accounts ??= vfs.children<UserAttrs>(ADMIN_ACCESS, USERS_PATH).then((users) =>
      new Map(users.filter(({ node }) => node.type === 'user').map(({ name, node }) => [node.attrs.uid, name]))
    );
  const groups = new Map<number, Promise<number[]>>();
  /** The groups the account `uid` is in; none for the guest, a share link or when no account has it. */
  const groupsOf = (uid: number) => {
    let gids = groups.get(uid);
    if (!gids) {
      gids = isLinkUid(uid) || isVisitor({ uid, gid: uid, gids: [] }) ? Promise.resolve([]) : namesByUid().then(async (names) => {
        const name = names.get(uid);
        return name === undefined ? [] : (await accessOfUser(vfs, ADMIN_ACCESS, name)).gids;
      });
      groups.set(uid, gids);
    }
    return gids;
  };

  /** Whether `set` lets `grantee` through. The administrator is let through everywhere but by a hidden node. */
  const lets = async (set: Grantees, grantee: string): Promise<boolean> => {
    if (set.has(grantee) || grantee === `u:${ADMIN_ACCESS.uid}`) return true;
    if (!grantee.startsWith('u:') || ![...set].some((other) => other.startsWith('g:'))) return false;
    return (await groupsOf(Number(grantee.slice(2)))).some((gid) => set.has(`g:${gid}`));
  };

  /** Whether everyone who passes all of `way` passes `set`: all that one of its sets lets through do. */
  const implies = async (way: readonly Grantees[], set: Grantees): Promise<boolean> => {
    // An administrator passes any other set, and not this one unless hidden things are shown.
    if (set.has(SEES_HIDDEN)) return way.some((own) => own.has(SEES_HIDDEN));
    for (const own of way) {
      if ((await Promise.all([...own].map((grantee) => lets(set, grantee)))).every(Boolean)) return true;
    }
    return false;
  };

  /** What someone has to pass to list the album's folder in the front at `path`. The folder may let in others than the front does, when either was given access by itself. */
  const wayToFolder = async (path: string, albumId: string): Promise<Grantees[] | undefined> => {
    const [way, front, folder] = await Promise.all([wayTo(path, READ | PASS), nodeAt(path), nodeAt(`${path}/${STACK_DIR}/${albumId}`)]);
    if (!way || !front) return undefined;
    // One not made yet gets the access the VFS gives what is made in the front, whose group always reads it.
    const access = folder?.props ?? { ...front.props, mode: front.props.mode | 0o050 };
    const readers = new Set([...grantedBy(front.props, READ), ...grantedBy(access, READ)]);
    return readers.has(ANYONE) ? way : [...way, readers];
  };

  const judge = async ({ frontId, albumId, targets }: StackLinks): Promise<Set<string>> => {
    const fronts = await Promise.all((frontPaths.get(frontId) ?? []).map((path) => wayToFolder(path, albumId)));
    const linkable = new Set<string>();
    if (fronts.length === 0) return linkable;
    for (const target of targets) {
      const way = await wayTo(target, READ);
      const passes = way && await Promise.all(fronts.flatMap((front) => way.map((set) => front ? implies(front, set) : false)));
      if (passes?.every(Boolean)) linkable.add(target);
    }
    return linkable;
  };

  const answers: Set<string>[] = [];
  for (let at = 0; at < stacks.length; at += CONCURRENCY) answers.push(...await Promise.all(stacks.slice(at, at + CONCURRENCY).map(judge)));
  return answers;
};
