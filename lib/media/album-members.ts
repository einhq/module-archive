/**
 * Who is in an album: the one place media's album rules are applied, from the album's side
 * (`albumMembers`) or from its members' (`albumsHolding`).
 *
 * - An album's media are its children — or, for an album that keeps them in a `files/` directory
 *   (one imported from the old system, or made from a staging group), that directory's children,
 *   while the album holds none of its own.
 * - A softlink child is a member too: a file added to an album, and a staging suggestion's
 *   members, are links, not files. The link is
 *   kept as `memberPath`, since removing it (not the file) is what takes a photo out.
 * - The `coverPhoto` link is not a member, nor are the `previous` and `next` links to the albums
 *   beside it in a series.
 * - Only original media count: pictures, video and recordings, not renditions made from them.
 * - Similar photos taken in a row fold onto one, as the album's `mediaStacks` manifest says
 *   (`album-stack`). A group folds only while its front and at least one more member are still in
 *   the album and readable, so a stale manifest never hides a photo.
 */

import { basename, dirname, resolve } from '@std/path';
import { type Access, type Command, type ContainerListing, isOriginalMedia, NodeAccessDeniedError, withoutHidden } from '@ein/client';
import { NODE_TYPE_ALBUM, NON_MEMBER_LINK_NAMES } from '@archive/media/types';
import { indexAlbumMediaStacks, MEDIA_STACKS_ATTR, parseAlbumMediaStacks } from '@archive/media/media-stacks';

type AlbumNode = Awaited<ReturnType<Command['sys']['vfs']['get']>>;

/** The lone media child of an imported album; descended into, never listed. */
const FILES_DIR_NAME = 'files';

/** Ceiling on how many entries one album contributes. */
const ALBUM_SCAN_LIMIT = 20000;

type AlbumMember = {
  /** The file, by its own path: a link's target with every link on the way followed. */
  path: string;
  /** The link inside the album, when the album links the file rather than holding it. */
  memberPath?: string;
  node: AlbumNode;
  /** The member this one folds onto in a stack, when it is not the one shown. */
  front?: string;
  /** On a stack's front: how many members the stack has. */
  stackCount?: number;
};

type AlbumMembers = {
  album: AlbumNode;
  /** Where the members live: the album, or its `files/` directory. */
  containerPath: string;
  /** Every member, in listing order; the caller orders them. */
  members: AlbumMember[];
  truncated: boolean;
};

/**
 * The access an album is read with for what is worked out for everyone who reads it (a cover, a
 * span, a count): the caller's, not seeing hidden nodes, so neither a hidden photo nor one that lies
 * in a hidden album or folder counts. Whoever reads a hidden album sees hidden nodes, so it is read
 * with the caller's own.
 */
export const everyonesAccess = async (cmd: Command, albumPath: string): Promise<Access> => {
  const everyones = withoutHidden(cmd.access);
  if (everyones === cmd.access) return everyones;
  try {
    await cmd.sys.vfs.get(everyones, albumPath);
    return everyones;
  } catch (error) {
    if (error instanceof NodeAccessDeniedError) return cmd.access;
    throw error;
  }
};

/** The members of the album that `access`, the caller's when left out, reads, with stacks marked. Throws when `path` is not an album. */
export const albumMembers = async (cmd: Command, path: string, access: Access = cmd.access): Promise<AlbumMembers> => {
  const vfs = cmd.sys.vfs;
  const album = await vfs.get(access, path);
  if (album.type !== NODE_TYPE_ALBUM) throw new Error(`${path}: not an album (is ${album.type})`);

  let containerPath = path;
  let entries = await vfs.children(access, path);
  const holdsMedia = entries.some((entry) => isOriginalMedia(entry.node) || (entry.node.props.softlink && !NON_MEMBER_LINK_NAMES.includes(entry.name)));
  if (!holdsMedia && entries.some((entry) => entry.name === FILES_DIR_NAME && entry.node.type === 'directory')) {
    containerPath = `${path}/${FILES_DIR_NAME}`;
    entries = await vfs.children(access, containerPath);
  }

  const truncated = entries.length > ALBUM_SCAN_LIMIT;
  const members: AlbumMember[] = [];
  const links: { target: string; memberPath: string }[] = [];
  for (const entry of entries.slice(0, ALBUM_SCAN_LIMIT)) {
    if (entry.node.props.softlink) {
      if (!NON_MEMBER_LINK_NAMES.includes(entry.name)) links.push({ target: resolve(containerPath, entry.node.props.softlink), memberPath: `${containerPath}/${entry.name}` });
      continue;
    }
    if (isOriginalMedia(entry.node)) members.push({ path: `${containerPath}/${entry.name}`, node: entry.node });
  }

  // In parallel: each is a path walk, and an auto album is all links. A member is named by the
  // path its link leads to, never through another link on the way, so what is written beside it
  // (its stack) is written where it is.
  const resolved = await Promise.all(links.map(async (link) => {
    try {
      const entry = await vfs.resolveEntry(access, link.target);
      return { ...link, target: entry.absPath, node: await vfs.get(access, entry) };
    } catch {
      // A dangling or unreadable member is skipped, not an error.
      return undefined;
    }
  }));
  for (const link of resolved) {
    if (link && isOriginalMedia(link.node)) members.push({ path: link.target, memberPath: link.memberPath, node: link.node });
  }

  markStacks(album, members);
  return { album, containerPath, members, truncated };
};

/** Mark each member of a live stack with its front, and the front with the stack's size. */
const markStacks = (album: AlbumNode, members: AlbumMember[]): void => {
  const { frontByMemberId } = indexAlbumMediaStacks(parseAlbumMediaStacks(album.attrs[MEDIA_STACKS_ATTR]));
  if (frontByMemberId.size === 0) return;

  const byId = new Map(members.map((member) => [member.node.id, member]));
  const groups = new Map<string, AlbumMember[]>();
  for (const member of members) {
    const frontId = frontByMemberId.get(member.node.id);
    if (!frontId || !byId.has(frontId)) continue;
    groups.set(frontId, [...(groups.get(frontId) ?? []), member]);
  }
  for (const [frontId, group] of groups) {
    if (group.length < 2) continue;
    const front = byId.get(frontId)!;
    front.stackCount = group.length;
    for (const member of group) if (member !== front) member.front = front.path;
  }
};

/** How many link targets one backlink query asks about. */
const LINK_TARGET_CHUNK = 2000;

/** The album among `albums` whose members `dir` holds: the album itself, or its `files/` directory. */
const albumOfDir = (dir: string, albums: ReadonlySet<string>): string | undefined => {
  if (albums.has(dir)) return dir;
  const parent = dirname(dir);
  return basename(dir) === FILES_DIR_NAME && albums.has(parent) ? parent : undefined;
};

/**
 * Which of `albums` hold each of the files at `paths`, by the rules above read from the member's
 * side: the album or its `files/` directory holds the file, or a link to it that is a member.
 * One backlink query per `LINK_TARGET_CHUNK` files, and no read per file. A path in no album is
 * left out of the answer.
 */
export const albumsHolding = async (cmd: Command, paths: string[], albums: ReadonlySet<string>): Promise<Map<string, Set<string>>> => {
  const holding = new Map<string, Set<string>>();
  const hold = (path: string, album: string | undefined) => {
    if (!album) return;
    let held = holding.get(path);
    if (!held) holding.set(path, held = new Set());
    held.add(album);
  };

  const wanted = [...new Set(paths)];
  for (const path of wanted) hold(path, albumOfDir(dirname(path), albums));
  for (let offset = 0; offset < wanted.length; offset += LINK_TARGET_CHUNK) {
    for (const link of await cmd.sys.vfs.findLinks(cmd.access, wanted.slice(offset, offset + LINK_TARGET_CHUNK), Number.MAX_SAFE_INTEGER)) {
      if (!NON_MEMBER_LINK_NAMES.includes(basename(link.absPath))) hold(link.target, albumOfDir(dirname(link.absPath), albums));
    }
  }
  return holding;
};

/**
 * The album to name each of the files at `paths` by, among those the caller reads: the one it lies
 * in, or else the first by path that links it. One in no album is left out. Each directory is read once.
 */
export const albumOfEach = async (cmd: Command, paths: string[]): Promise<Map<string, { path: string; name: string }>> => {
  const wanted = [...new Set(paths)];
  const links = (await cmd.sys.vfs.findLinks(cmd.access, wanted, Number.MAX_SAFE_INTEGER)).map((link) => link.absPath);
  const albums = new Map<string, string>();
  const candidates = new Set([...wanted, ...links].map((path) => dirname(path)).flatMap((dir) => basename(dir) === FILES_DIR_NAME ? [dir, dirname(dir)] : [dir]));
  await Promise.all([...candidates].map(async (dir) => {
    const node = await cmd.sys.vfs.get<{ name?: string }>(cmd.access, dir).catch(() => null);
    if (node?.type === NODE_TYPE_ALBUM) albums.set(dir, node.attrs.name || basename(dir));
  }));

  const holding = await albumsHolding(cmd, wanted, new Set(albums.keys()));
  const named = new Map<string, { path: string; name: string }>();
  for (const [path, held] of holding) {
    const own = albumOfDir(dirname(path), held);
    const album = own ?? [...held].sort()[0];
    named.set(path, { path: album, name: albums.get(album)! });
  }
  return named;
};

/** The members the album shows: a stack's front, never the photos folded under it. */
export const visibleMembers = (members: AlbumMember[]): AlbumMember[] => members.filter((member) => !member.front);

/** The listing `search --under` reads (`@ein/client` `ContainerListing`). */
export const containerListing = ({ members, truncated }: AlbumMembers): ContainerListing => ({
  members: members.map((member) => ({
    path: member.path,
    id: member.node.id,
    ...(member.memberPath ? { memberPath: member.memberPath } : {}),
    ...(member.front ? { front: member.front } : {}),
    ...(member.stackCount ? { stackCount: member.stackCount } : {}),
  })),
  truncated,
});

/** The album `path` is in, the nearest album above it, or undefined outside every album. `seen` keeps the answers between calls. */
export const albumAbove = async (cmd: Command, path: string, seen: Map<string, string | undefined>): Promise<string | undefined> => {
  const passed: string[] = [];
  let found: string | undefined;
  for (let dir = dirname(path); dir !== '/'; dir = dirname(dir)) {
    if (seen.has(dir)) {
      found = seen.get(dir);
      break;
    }
    passed.push(dir);
    const node = await cmd.sys.vfs.get(cmd.access, dir).catch(() => null);
    if (node?.type === NODE_TYPE_ALBUM) {
      found = dir;
      break;
    }
  }
  for (const dir of passed) seen.set(dir, found);
  return found;
};
