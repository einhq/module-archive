/**
 * Whose the files of a staging area are: always its owner's, whose home it lies in. Filing into a
 * new album gives the files to the library's default owner, so one that comes back has to be given
 * back (`giveBack`), with everything stored under it: a file its owner may not change can be
 * neither filed nor discarded.
 *
 * Who made the album may only look at it when the default access says so. The server records who made
 * it and what they filed into it (`recordFiled`); an undo then takes the album back for them as long
 * as it is as they made it (`takeBack`).
 */
import type { StagedAccess } from '@archive/staging/api';
import { ADMIN_ACCESS, type Command, isAdmin, isHiddenMode, type Node, readSystemSettings, resolveDefaultOwnership, verifyAccess } from '@ein/client';
import { withAlbumLock } from '@archive/media/album-lock';
import { PROFILE_NAME } from '@archive/media/album-profile';
import { NON_MEMBER_LINK_NAMES } from '@archive/media/types';
import { dirname, join } from '@std/path';

type Vfs = Command['sys']['vfs'];
type Access = Command['access'];

/** A staged file or folder to give back, and the sharing it is given with. */
type Returning = { path: string; id: string; access: StagedAccess };

/** The attr of a node that holds its own access against changes made further up (`access-set --pin`). */
const PINNED_ATTR = 'accessPinned';

/** The bits of a mode that say what its group and everyone else may do. */
const SHARED_BITS = 0o077;

/** Entries read from a folder per page. */
const PAGE = 1000;

/**
 * The mode of a node stored under a file shared as `shared`: its own owner's bits, and the group's
 * and everyone's as the file has them, with the right to enter a directory wherever they may read it.
 */
const modeUnder = (node: Node, shared: number): number => {
  const bits = shared & SHARED_BITS;
  return (node.props.mode & ~SHARED_BITS) | bits | (node.type === 'directory' ? (bits & 0o044) >> 2 : 0);
};

/**
 * Give each of `returning` to `owner` with its sharing, and what is stored under a file along with
 * it, but for what holds its own access (`access-set --pin`), and what is hidden or closed to a
 * caller who is no administrator. A folder is given back alone. The server
 * writes as the administrator, since nobody else gives a node to another user: the caller has
 * checked that each lies in `owner`'s staging area and is theirs to have.
 *
 * A node with a name elsewhere too is left as it is: it is not staging's alone to give. Answers
 * the paths given back, and those that could not be.
 */
export const giveBack = async (
  vfs: Vfs,
  access: Access,
  owner: { uid: number; gid: number },
  returning: Returning[],
): Promise<{ given: string[]; failed: { path: string; error: string }[] }> => {
  const writer: Access = { ...access, admin: true, seesHidden: true };
  const closed = (node: Node): boolean => !isAdmin(access) && node.props.softlink === undefined && (isHiddenMode(node.props.mode) || !verifyAccess(access, node.props, 'r'));
  const given: string[] = [];
  const failed: { path: string; error: string }[] = [];
  if (returning.length === 0) return { given, failed };

  const parents = await vfs.getParentLinksByIds(writer, returning.map((each) => each.id));
  const nodes = await vfs.getNodesByIds(writer, returning.map((each) => each.id));
  const own = returning.flatMap((each) => {
    const node = nodes.get(each.id);
    return node && (parents.get(each.id)?.length ?? 0) <= 1 ? [{ ...each, node }] : [];
  });

  // What lies under the files first, a level at a time, so a run cut off finds the files again.
  let level = own.filter((each) => each.node.type !== 'directory').map(({ path, access: shared }) => ({ path, shared }));
  while (level.length > 0) {
    const listings = await vfs.childrenMany(writer, level.map((each) => each.path), { all: true });
    const below = listings.flatMap((listing, i) => {
      const children = listing.status === 'fulfilled' ? listing.value : [];
      return children.filter((child) => child.node.attrs[PINNED_ATTR] !== true && !closed(child.node)).map((child) => ({
        path: join(level[i].path, child.name),
        shared: level[i].shared,
        node: child.node,
      }));
    });
    await vfs.updateEach(
      writer,
      below.map(({ path, shared, node }) => ({
        ref: path,
        follow: false,
        props: node.props.softlink !== undefined
          ? { uid: owner.uid, gid: shared.gid }
          : { uid: owner.uid, gid: shared.gid, mode: modeUnder(node, shared.mode), acl: shared.acl ?? [] },
      })),
    );
    level = below.filter((each) => each.node.props.softlink === undefined).map(({ path, shared }) => ({ path, shared }));
  }

  const settled = await vfs.updateEach(
    writer,
    own.map(({ path, access: shared }) => ({ ref: path, follow: false, props: { uid: owner.uid, gid: shared.gid, mode: shared.mode, acl: shared.acl ?? [] } })),
  );
  settled.forEach((outcome, i) => {
    if (outcome.status === 'fulfilled') given.push(own[i].path);
    else failed.push({ path: own[i].path, error: outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason) });
  });
  return { given, failed };
};

/**
 * The files and folders at any depth under the folder `root` that are someone else's than
 * `owner`'s, each with the sharing it is to be given back with: its owner's alone. Folders are read a page at a time and files not
 * entered; a softlink is nobody's to file.
 */
export const othersIn = async (vfs: Vfs, access: Access, root: string, owner: { uid: number; gid: number }): Promise<Returning[]> => {
  const found: Returning[] = [];
  const folders = [root];
  for (let folder = folders.pop(); folder !== undefined; folder = folders.pop()) {
    let after: string | undefined;
    while (true) {
      const page = await vfs.children(access, folder, { page: { limit: PAGE, ...(after !== undefined ? { after } : {}) }, attrs: [] });
      for (const { name, node } of page) {
        if (node.props.softlink !== undefined) continue;
        const path = `${folder}/${name}`;
        const isFolder = node.type === 'directory';
        if (isFolder) folders.push(path);
        if (node.props.uid !== owner.uid) {
          const mode = (node.props.mode & ~(SHARED_BITS | 0o700)) | (isFolder ? 0o700 : 0o600);
          found.push({ path, id: node.id, access: { mode, gid: owner.gid } });
        }
      }
      if (page.length < PAGE) break;
      after = page[page.length - 1].name;
    }
  }
  return found;
};

/**
 * Where the server records who filed what into a new album, a file per album named by its node id. It
 * is the administrator's alone: what it says decides whose an album may become, so no member may
 * write it.
 */
const FILED_ROOT = ['/var', 'lib', 'archive', 'filed'] as const;
const FILED_PATH = FILED_ROOT.join('/');

/** One album's record: the uid of who made it, and the ids of the files they filed into it. */
type FiledRecord = { uid: number; files: string[] };

/** What a new album has beside its files: `files/` itself, and the links to its labels and other relations. */
const FILES_DIR = 'files';
export const RELATIONS_DIR = 'relations';

/**
 * The library's default owner as the system's own settings and accounts name them; `access`'s uid when
 * they name none. Nothing of the caller's environment enters, since it decides what they may take.
 */
export const defaultOwnerOf = async (vfs: Vfs, access: Access): Promise<number> =>
  (await resolveDefaultOwnership({ sys: { vfs }, env: { ...await readSystemSettings(vfs) } }, access)).uid;

/**
 * Record that the caller filed `files` (node ids) into the new album `album` (its id), when it may go
 * to a default owner who is someone else, and drop the records of albums that are no more. An album
 * made by anyone else has none, nor one left from when its group was an album before. A record
 * that cannot be written leaves only the album's undo to an administrator, so it fails nothing.
 */
export const recordFiled = async (cmd: Command, album: string, files: string[]): Promise<void> => {
  const { vfs } = cmd.sys;
  try {
    if (isAdmin(cmd.access) || (await defaultOwnerOf(vfs, cmd.access)) === cmd.access.uid) {
      if (await vfs.exists(ADMIN_ACCESS, `${FILED_PATH}/${album}`)) await vfs.unlink(ADMIN_ACCESS, `${FILED_PATH}/${album}`, FILED_PATH);
      return;
    }
    const own = { uid: ADMIN_ACCESS.uid, gid: ADMIN_ACCESS.gid };
    let at: string = FILED_ROOT[0];
    for (const name of FILED_ROOT.slice(1)) {
      await vfs.ensure(ADMIN_ACCESS, 'directory', at, name, { props: { ...own, mode: name === 'filed' ? 0o700 : 0o755 } });
      at = `${at}/${name}`;
    }
    await vfs.ensure(ADMIN_ACCESS, 'file', FILED_PATH, album, { props: { ...own, mode: 0o600, tier: 'db' }, attrs: { mimetype: 'application/json' } });
    await vfs.rewrite(ADMIN_ACCESS, `${FILED_PATH}/${album}`, () => JSON.stringify({ uid: cmd.access.uid, files } satisfies FiledRecord));

    const recorded = (await vfs.children(ADMIN_ACCESS, FILED_PATH, { attrs: [] })).map((child) => child.name);
    const there = await vfs.getParentLinksByIds({ ...ADMIN_ACCESS, seesHidden: true }, recorded);
    const gone = recorded.filter((id) => !there.get(id)?.length).map((id) => `${FILED_PATH}/${id}`);
    if (gone.length > 0) await vfs.unlinkMany(ADMIN_ACCESS, gone);
  } catch {
    // Undoing the album is an administrator's.
  }
};

/** A node id, which names a record: an undo's ids come from files members may write, and must lead nowhere else. */
const NODE_ID = /^[0-9A-HJKMNP-TV-Z]{26}$/;

/** The record of the album `id`, when the caller is who made it; one that cannot be read is none. */
const filedByCaller = async (vfs: Vfs, access: Access, id: string): Promise<FiledRecord | undefined> => {
  const path = `${FILED_PATH}/${id}`;
  if (!NODE_ID.test(id) || !(await vfs.exists(ADMIN_ACCESS, path))) return undefined;
  try {
    const handle = await vfs.open(ADMIN_ACCESS, path, { mode: 'r' });
    try {
      const record = JSON.parse(await new Response(handle.readable).text()) as FiledRecord;
      return record.uid === access.uid ? record : undefined;
    } finally {
      await handle.close();
    }
  } catch {
    return undefined;
  }
};

/** Drop the record of the album `id`, undone by the caller: who made it, or an administrator. */
export const forgetFiled = async (vfs: Vfs, access: Access, id: string): Promise<void> => {
  if (!NODE_ID.test(id)) return;
  const path = `${FILED_PATH}/${id}`;
  if (isAdmin(access) ? await vfs.exists(ADMIN_ACCESS, path) : await filedByCaller(vfs, access, id)) await vfs.unlink(ADMIN_ACCESS, path, FILED_PATH);
};

/** An undo to take an album back for: what of its plan `takeBack` checks. */
type Undoing = {
  moves: { id: string; from: string }[];
  /** The ids of the moves whose file is where the decision put it. */
  inPlace: ReadonlySet<string>;
  /** Where each file is now, by id. */
  now: ReadonlyMap<string, string>;
  /** Where the group that became the album goes back to. */
  group?: string;
};

/**
 * Give the caller back the new album `id`, at `path`, which they made and may only look at since it
 * became the library's default owner's: the album and its files, for an undo to move with the
 * caller's own authority. Nothing is given when the caller may write the album. What is stored under
 * the files stays as it is, for `giveBack`. Answers the ids of the files the caller filed into it, so
 * an undo cut off after this and run again still knows which to give back whole.
 *
 * The undo's plan is a file the caller may write, so it alone gives them nothing: the server's record
 * must name them and every file in the album (`recordFiled`). Throws, with nothing changed, unless
 *
 * - the album and its files are the default owner's or the caller's, readable to the caller, not
 *   hidden and nowhere else, and the album holds nothing else;
 * - every file of the plan is in the album under the name it was filed with, or still staged;
 * - each place in staging the undo puts something back in is free, so nothing is left half-way.
 */
export const takeBack = async (cmd: Command, id: string, path: string, undoing: Undoing): Promise<Set<string>> => {
  const { vfs } = cmd.sys;
  const { access } = cmd;
  if (isAdmin(access)) return new Set();
  if (verifyAccess(access, (await vfs.get(access, path)).props, 'w')) return new Set((await filedByCaller(vfs, access, id))?.files);

  const writer: Access = { ...access, admin: true, seesHidden: true };
  const owners = [access.uid, await defaultOwnerOf(vfs, access)];
  return await withAlbumLock(id, async () => {
    const refuse = () => new Error(`you may only look at ${path} now, and it is not known to be as you made it: an administrator can undo this`);
    const assertMayChange = async (folder: string) => {
      const props = await vfs.get(access, folder).then((node) => node.props, () => undefined);
      if (!props || !verifyAccess(access, props, 'w') || !verifyAccess(access, props, 'x')) throw new Error(`cannot write to ${folder}`);
    };
    const theirs = (node: Node) => owners.includes(node.props.uid) && !isHiddenMode(node.props.mode) && verifyAccess(access, node.props, 'r');
    const record = await filedByCaller(vfs, access, id);
    const album = await vfs.get(writer, path, { follow: false });
    if (!record || album.id !== id || !theirs(album)) throw refuse();

    const filed = new Set(record.files);
    const beside: string[] = [];
    const files: { path: string; id: string }[] = [];
    const take = (at: string, node: Node) => {
      if (node.type !== 'file' || node.props.softlink !== undefined || !filed.has(node.id) || !undoing.inPlace.has(node.id) || !theirs(node)) throw refuse();
      files.push({ path: at, id: node.id });
    };
    for (const { name, node } of await vfs.children(writer, path, { all: true })) {
      const at = `${path}/${name}`;
      const isFolder = node.type === 'directory' && node.props.softlink === undefined;
      const isLink = node.props.softlink !== undefined && NON_MEMBER_LINK_NAMES.includes(name);
      if (isLink || name === PROFILE_NAME || (isFolder && (name === FILES_DIR || name === RELATIONS_DIR))) {
        if (owners.includes(node.props.uid) || (isFolder && name === RELATIONS_DIR)) beside.push(at);
        if (isFolder && name === FILES_DIR) {
          for (const child of await vfs.children(writer, at, { all: true })) take(`${at}/${child.name}`, child.node);
        }
      } else take(at, node);
    }
    const held = new Set(files.map((file) => file.id));
    if (undoing.moves.some((move) => !held.has(move.id) && undoing.now.get(move.id) !== move.from)) throw refuse();
    const parents = await vfs.getParentLinksByIds(writer, [...held]);
    if (files.some((file) => (parents.get(file.id)?.length ?? 0) > 1)) throw refuse();

    const back = [...undoing.moves.filter((move) => held.has(move.id)).map((move) => move.from), ...(undoing.group !== undefined ? [undoing.group] : [])];
    for (const folder of new Set([dirname(path), ...back.map((to) => dirname(to))])) await assertMayChange(folder);
    for (const to of back) if (await vfs.exists(writer, to, { follow: false })) throw new Error(`${to} is there again: move it away to undo this`);

    // The album last, so an undo cut off here finds it still to take back.
    for (const paths of [[...files.map((file) => file.path), ...beside], [path]]) {
      const settled = await vfs.updateMany(writer, paths, { follow: false, props: { uid: access.uid } });
      const failed = settled.find((outcome) => outcome.status === 'rejected');
      if (failed) throw failed.reason;
    }
    return held;
  });
};
