/**
 * Whose the files of a staging area are: always its owner's, whose home it lies in. Filing into a
 * new album gives the files to the library's default owner, so one that comes back has to be given
 * back (`giveBack`), with everything stored under it: a file its owner may not change can be
 * neither filed nor discarded.
 *
 * A journal entry lies in that home as well, so it proves nothing: the server records whose the files
 * of each filing were (`recordFiling`), and an undo gives a member back only what a record says was theirs
 * (`filedBy`), as `staging init` does with what an undo cut off left (`everFiledBy`). What has no record,
 * from an undo of a filing by archive up to 0.22.22 say, an administrator gives them (`staging-owner-repair`).
 * The record also says what the entry's plan was (`filingOf`): only by that plan does an administrator's
 * undo of someone else's entry go with the administrator's authority.
 *
 * Who made the album may only look at it when the default access says so. The server records who made
 * it and what they put in it (`recordFiled`); an undo then takes the album back for them as long
 * as it is as they made it (`takeBack`).
 */
import type { SharedAlike, StagedAccess, StagingUndoPlan } from '@archive/staging/api';
import { ADMIN_ACCESS, type Command, isAdmin, isHiddenMode, MODE_HIDDEN, type Node, resolveDefaultOwnership, shq, verifyAccess } from '@ein/client';
import { withAlbumLock } from '@archive/media/album-lock';
import { PROFILE_NAME } from '@archive/media/album-profile';
import { NON_MEMBER_LINK_NAMES } from '@archive/media/types';
import { stagingRoots } from '@archive/staging/paths';
import { basename, dirname, join } from '@std/path';
import { decodeTime } from '@std/ulid';

type Vfs = Command['sys']['vfs'];
type Access = Command['access'];

/** A staged file or folder to give back, and the sharing it is given with. */
type Returning = { path: string; id: string; access: StagedAccess };

/** What lies in a staging area that is someone else's: how it would be given back, and its props now. */
type Others = Returning & { props: Node['props'] };

/** The attr of a node that holds its own access against changes made further up (`access-set --pin`). */
export const PINNED_ATTR = 'accessPinned';

/** The bits of a mode that say what its group and everyone else may do. */
const SHARED_BITS = 0o077;

/** Entries read from a folder per page. */
const PAGE = 1000;

/** Nodes whose moves are read from the audit trail at a time. */
const TRAILS_AT_ONCE = 8;

/** Moves of one node read from the audit trail; one moved as often counts as brought from elsewhere. */
const MOVES_READ = 100;

/** Files and folders whose contents are listed at a time while a filing is recorded. */
const LISTED_AT_ONCE = 200;

/**
 * The mode of a node stored under a file shared as `shared`: its own owner's bits, and the group's
 * and everyone's as the file has them, with the right to enter a directory wherever they may read it.
 */
const modeUnder = (node: Node, shared: number): number => {
  const bits = shared & SHARED_BITS;
  return (node.props.mode & ~SHARED_BITS) | bits | (node.type === 'directory' ? (bits & 0o044) >> 2 : 0);
};

/**
 * What the server's records say was a member's when it was filed: the files, each with when that was
 * (when the file was made, if the record does not say), and what was stored under them (`under`), by node id.
 * What a filed folder held counts as filed itself.
 */
type Filed = { files: Map<string, number>; under: Set<string> };

/** One node's change: where it is, which node that must be, and what to set on it. */
type Change = { path: string; id: string; props: Partial<Pick<Node['props'], 'uid' | 'gid' | 'mode' | 'acl'>> };

/**
 * Make `changes` as `writer`, the server, those with the same props together. A path may lie where a
 * member can put something else at it, so each write is refused unless one of `changes`' nodes is
 * there. Answers one result per change, in order.
 */
const changeEach = async (vfs: Vfs, writer: Access, changes: Change[]): Promise<PromiseSettledResult<Node>[]> => {
  const alike = new Map<string, number[]>();
  changes.forEach(({ props }, i) => {
    const key = JSON.stringify(props);
    const indexes = alike.get(key);
    if (indexes) indexes.push(i);
    else alike.set(key, [i]);
  });
  const ids = new Set(changes.map((change) => change.id));
  const guard = (node: Node) => {
    if (!ids.has(node.id)) throw new Error('something else is there now');
  };
  const results: PromiseSettledResult<Node>[] = new Array(changes.length);
  for (const indexes of alike.values()) {
    const settled = await vfs.updateMany(writer, indexes.map((i) => changes[i].path), { follow: false, props: changes[indexes[0]].props, guard });
    settled.forEach((outcome, i) => results[indexes[i]] = outcome);
  }
  return results;
};

/** A node under a filed photo, and when that was filed. */
type Under = { id: string; since: number };

/**
 * The ids of those of `nodes` that were moved to where they lie from another folder since their photo was
 * filed, or were at any time given a second name, by which something could be put in them from elsewhere.
 * The audit trail says so, which no member can write; a node's own attrs are of whoever may write it.
 * A new name in the same place, as a finished rendition gets, is no such move.
 */
const broughtIn = async (vfs: Vfs, nodes: Under[]): Promise<Set<string>> => {
  const brought = new Set<string>();
  for (let start = 0; start < nodes.length; start += TRAILS_AT_ONCE) {
    await Promise.all(
      nodes.slice(start, start + TRAILS_AT_ONCE).map(async ({ id, since }) => {
        const made = decodeTime(id);
        const moves = await vfs.audit(ADMIN_ACCESS, { nodeId: id, op: 'move', since: Math.max(since, made), limit: MOVES_READ });
        const elsewhere = moves.some(({ path, fromPath }) => fromPath === undefined || dirname(fromPath) !== dirname(path));
        let away = elsewhere || moves.length >= MOVES_READ;
        // A name taken away was a second one, also when giving it left no record, as in a folder the trail skips.
        for (const op of ['link', 'unlink'] as const) away ||= (await vfs.audit(ADMIN_ACCESS, { nodeId: id, op, since: made, limit: 1 })).length > 0;
        if (away) brought.add(id);
      }),
    );
  }
  return brought;
};

/**
 * Give each of `returning` to `owner` with its sharing, and what is stored under a file along with
 * it, but for what holds its own access (`access-set --pin`), and what is hidden from or closed to a
 * caller who is no administrator, and what has a name elsewhere too. A member may have put something
 * of someone else's under a file, so with `recorded` what is there is given only when it is named as
 * theirs, or is theirs, or is the default owner's and was made there after the file was filed, as a face found in it since is:
 * neither it nor a folder it lies in was put there since (`broughtIn`).
 * A folder is given back alone; `shareInsideAgain` sees to what is in it. The server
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
  recorded?: Filed,
): Promise<{ given: string[]; failed: { path: string; error: string }[] }> => {
  const writer: Access = { ...access, admin: true, seesHidden: true };
  const closed = (node: Node): boolean =>
    !isAdmin(access) && node.props.softlink === undefined && ((isHiddenMode(node.props.mode) && access.seesHidden !== true) || !verifyAccess(access, node.props, 'r'));
  const defaultOwner = await defaultOwnerOf(vfs, access);
  /**
   * Whether `node`, stored under a file filed at `since` and named `names` times, is the owner's to have:
   * `if made there` when that is so only of one that neither was brought there nor lies in what was.
   */
  const isOwners = (node: Node, since: number, names: number): boolean | 'if made there' => {
    if (recorded?.under.has(node.id)) return true;
    if (names > 1) return false;
    if (!recorded || node.props.uid === owner.uid) return true;
    return node.props.uid === defaultOwner && decodeTime(node.id) >= since && 'if made there';
  };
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
  let level = own.filter((each) => each.node.type !== 'directory').map(({ path, id, access: shared }) => ({
    path,
    shared,
    since: recorded?.files.get(id) ?? 0,
    within: [] as string[],
  }));
  /** What the audit trail has been asked about, and what of it was brought in. */
  const asked = new Set<string>();
  const brought = new Set<string>();
  while (level.length > 0) {
    const listings = await vfs.childrenMany(writer, level.map((each) => each.path), { all: true });
    const names = await vfs.getParentLinksByIds(writer, listings.flatMap((listing) => listing.status === 'fulfilled' ? listing.value.map((child) => child.node.id) : []));
    const found = listings.flatMap((listing, i) =>
      (listing.status === 'fulfilled' ? listing.value : []).flatMap(({ name, node }) => {
        const owners = node.attrs[PINNED_ATTR] !== true && !closed(node) && isOwners(node, level[i].since, names.get(node.id)?.length ?? 0);
        if (owners === false) return [];
        const { path, shared, since, within } = level[i];
        return [{ path: join(path, name), shared, since, node, owners, within: [...within, node.id] }];
      })
    );
    // A move is recorded of the folder alone, not of what is in it, so each folder on the way is asked about too.
    const unasked = new Map<string, Under>();
    for (const { owners, within, since } of found) {
      if (owners !== 'if made there') continue;
      for (const id of within) if (!asked.has(id)) unasked.set(id, { id, since });
    }
    for (const id of unasked.keys()) asked.add(id);
    for (const id of await broughtIn(vfs, [...unasked.values()])) brought.add(id);
    const below = found.filter(({ owners, within }) => owners === true || !within.some((id) => brought.has(id)));
    await changeEach(
      vfs,
      writer,
      below.map(({ path, shared, node }) => ({
        path,
        id: node.id,
        props: node.props.softlink !== undefined
          ? { uid: owner.uid, gid: shared.gid }
          : { uid: owner.uid, gid: shared.gid, mode: modeUnder(node, shared.mode), acl: shared.acl ?? [] },
      })),
    );
    level = below.filter((each) => each.node.props.softlink === undefined).map(({ path, shared, since, within }) => ({ path, shared, since, within }));
  }

  const settled = await changeEach(
    vfs,
    writer,
    own.map(({ path, id, access: shared }) => ({ path, id, props: { uid: owner.uid, gid: shared.gid, mode: shared.mode, acl: shared.acl ?? [] } })),
  );
  settled.forEach((outcome, i) => {
    if (outcome.status === 'fulfilled') given.push(own[i].path);
    else failed.push({ path: own[i].path, error: outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason) });
  });
  return { given, failed };
};

/** One sharing as a key: its group, the bits of its mode in `bits`, and its access list. */
const sharingKey = ({ gid, mode, acl }: StagedAccess, bits: number): string => JSON.stringify([gid, mode & bits, acl ?? []]);

/** Whether only its owner may do anything with what is shared so. */
export const isPrivate = ({ mode, acl }: StagedAccess): boolean => (mode & SHARED_BITS) === 0 && !acl?.length;

/** Whether `a` and `b` have the same sharing, their owners' bits included, whether hidden or not. */
export const isSharedAlike = (a: StagedAccess, b: StagedAccess): boolean => sharingKey(a, ~MODE_HIDDEN) === sharingKey(b, ~MODE_HIDDEN);

/**
 * The sharing of what `folders` hold at any depth, as the caller sees it, those alike together. What
 * holds its own access (`access-set --pin`) is left out with all below it, as filing passes it over,
 * and so is what is stored under a file.
 */
export const sharingInside = async (vfs: Vfs, access: Access, folders: string[]): Promise<SharedAlike[]> => {
  const alike = new Map<string, SharedAlike>();
  const seen = new Set<string>();
  let level = folders;
  while (level.length > 0) {
    const listings = await vfs.childrenMany(access, level, { all: true });
    const below: string[] = [];
    listings.forEach((listing, i) => {
      for (const { name, node } of listing.status === 'fulfilled' ? listing.value : []) {
        // A node can hang in several folders, itself included.
        if (node.attrs[PINNED_ATTR] === true || seen.has(node.id)) continue;
        seen.add(node.id);
        const { mode, gid, acl } = node.props;
        const shared: StagedAccess = { mode, gid, ...(acl && acl.length > 0 ? { acl } : {}) };
        const key = sharingKey(shared, ~0);
        const same = alike.get(key);
        if (same) same.ids.push(node.id);
        else alike.set(key, { ids: [node.id], ...shared });
        if (node.type !== 'file' && node.props.softlink === undefined) below.push(join(level[i], name));
      }
    });
    level = below;
  }
  return [...alike.values()];
};

/**
 * A file or folder back in staging: where it is, itself as it was filed, the sharing it had before, and the uid of the
 * staging area's owner. With `resumed` an undo that was cut off had moved it, so what is in it may have been shared otherwise since.
 */
type Back = { path: string; node: Node; access: StagedAccess; owner?: number; resumed?: boolean };

/** Paths per `access-set`, so a command line stays short. */
const HIDE_CHUNK = 200;

/**
 * Give what is in each of `back` the sharing it had before it was filed, with the caller's own
 * authority: what `inside` names, that; anything else still shared as its file or folder was in the
 * album, and of the same owner, no more than what holds it had, with a file's access list and
 * hidden as the file was when it is under one. What holds its own access (`access-set --pin`) or has a
 * name elsewhere too stays as it is, with all below it, and what is hidden stays hidden. What was
 * hidden before, and shown again with a folder that had been filed into a hidden album, is hidden again.
 * In what is `resumed`, only what is still shared as in the album, or was just given back (`given`, paths), gets its sharing.
 *
 * `inside` is of a file the staging area's owner may write, so an administrator goes by it only for
 * what is that owner's.
 */
export const shareInsideAgain = async (cmd: Command, back: Back[], inside: SharedAlike[], given: ReadonlySet<string>): Promise<void> => {
  const { vfs } = cmd.sys;
  const reader: Access = { ...cmd.access, admin: true, seesHidden: true };
  const before = new Map(inside.flatMap(({ ids, ...shared }) => ids.map((id) => [id, shared] as const)));
  const levels: Change[][] = [];
  const hide: string[] = [];
  const seen = new Set(back.map((each) => each.node.id));
  let level = back.filter((each) => each.node.props.softlink === undefined).map(({ path, node, access, owner, resumed }) => ({
    path,
    asFiled: resumed ? node.props : undefined,
    owner,
    shared: access,
    uid: node.props.uid,
    filed: sharingKey(node.props, SHARED_BITS),
    inFile: node.type === 'file',
  }));
  while (level.length > 0) {
    const listings = await vfs.childrenMany(cmd.access, level.map((each) => each.path), { all: true });
    const names = await vfs.getParentLinksByIds(reader, listings.flatMap((listing) => listing.status === 'fulfilled' ? listing.value.map((child) => child.node.id) : []));
    const below: typeof level = [];
    const changes: Change[] = [];
    listings.forEach((listing, i) => {
      const { path: parent, asFiled, owner, shared, uid, filed, inFile } = level[i];
      for (const { name, node } of listing.status === 'fulfilled' ? listing.value : []) {
        if (node.attrs[PINNED_ATTR] === true || seen.has(node.id) || (names.get(node.id)?.length ?? 0) > 1) continue;
        seen.add(node.id);
        const path = join(parent, name);
        const { mode } = node.props;
        const isLink = node.props.softlink !== undefined;
        const had = !isAdmin(cmd.access) || node.props.uid === owner ? before.get(node.id) : undefined;
        if (had) {
          // A link is hidden with what it leads to, whatever it was before.
          const own = isLink ? had.mode & ~MODE_HIDDEN : had.mode;
          // What the owner may do tells more, but filing leaves that as it was on what is another owner's.
          const isAsFiled = asFiled === undefined || given.has(path) ||
            (node.props.uid === uid ? isSharedAlike(node.props, asFiled) : sharingKey(node.props, SHARED_BITS) === filed);
          if (isAsFiled) changes.push({ path, id: node.id, props: { gid: had.gid, mode: own | (mode & MODE_HIDDEN), acl: had.acl ?? [] } });
          if (isHiddenMode(own) && !isHiddenMode(mode)) hide.push(path);
        } else if (node.props.uid === uid && sharingKey(node.props, SHARED_BITS) === filed) {
          const hidden = inFile ? shared.mode & MODE_HIDDEN : 0;
          changes.push({
            path,
            id: node.id,
            props: isLink ? { gid: shared.gid } : { gid: shared.gid, mode: (mode & modeUnder(node, shared.mode)) | hidden, acl: inFile ? shared.acl ?? [] : [] },
          });
        }
        if (!isLink) below.push({ path, asFiled, owner, shared: had ?? shared, uid, filed, inFile: inFile || node.type === 'file' });
      }
    });
    levels.push(changes);
    level = below;
  }
  // The deepest first: what holds them may be closed to the caller too once it has its own sharing.
  for (const changes of levels.reverse()) {
    const settled = await changeEach(vfs, cmd.access, changes);
    // A group the caller is not in is not theirs to give: closed to the group it has instead.
    const refused = changes.filter(({ props }, i) => settled[i].status === 'rejected' && props.mode !== undefined);
    await changeEach(vfs, cmd.access, refused.map(({ path, id, props }) => ({ path, id, props: { mode: props.mode! & ~0o070, acl: props.acl } })));
  }
  // `access-set` hides the links to what it hides as well.
  for (let i = 0; i < hide.length; i += HIDE_CHUNK) {
    await cmd.execute(`access-set ${hide.slice(i, i + HIDE_CHUNK).map(shq).join(' ')} --hide --no-recursive`);
  }
};

/**
 * The files and folders at any depth under the folder `root` that are someone else's than
 * `owner`'s, each with the sharing it is to be given back with: its owner's alone. Folders are read a page at a time and files not
 * entered; a softlink is nobody's to file.
 */
export const othersIn = async (vfs: Vfs, access: Access, root: string, owner: { uid: number; gid: number }): Promise<Others[]> => {
  const found: Others[] = [];
  const folders = [root];
  // A folder can hang in several folders, itself included.
  const seen = new Set<string>();
  for (let folder = folders.pop(); folder !== undefined; folder = folders.pop()) {
    let after: string | undefined;
    while (true) {
      const page = await vfs.children(access, folder, { page: { limit: PAGE, ...(after !== undefined ? { after } : {}) }, attrs: [] });
      for (const { name, node } of page) {
        if (node.props.softlink !== undefined) continue;
        const path = `${folder}/${name}`;
        const isFolder = node.type === 'directory';
        if (isFolder) {
          if (seen.has(node.id)) continue;
          seen.add(node.id);
          folders.push(path);
        }
        if (node.props.uid !== owner.uid) {
          const mode = (node.props.mode & ~(SHARED_BITS | 0o700)) | (isFolder ? 0o700 : 0o600);
          found.push({ path, id: node.id, access: { mode, gid: owner.gid }, props: node.props });
        }
      }
      if (page.length < PAGE) break;
      after = page[page.length - 1].name;
    }
  }
  return found;
};

/**
 * Those of `others` that the server may give back without an administrator's say: `filed` says they were
 * their staging area's owner's, the default owner holds them now, and `caller`, that owner or an administrator, may see them.
 */
export const returnable = (others: Others[], filed: Filed, defaultOwner: number, caller: Access): Others[] =>
  others.filter(({ id, props }) =>
    filed.files.has(id) && props.uid === defaultOwner && (isAdmin(caller) || ((!isHiddenMode(props.mode) || caller.seesHidden === true) && verifyAccess(caller, props, 'r')))
  );

/**
 * Where the server records who filed what, a file per new album and per journal entry of a filing,
 * named by its node id. It is the administrator's alone: what it says decides whose an album or a file
 * may become, so no member may write it.
 */
const FILED_ROOT = ['/var', 'lib', 'archive', 'filed'] as const;
const FILED_PATH = FILED_ROOT.join('/');

/**
 * What else than filed files the maker of a new album put in it, whose owner that does not change: a
 * link made there (`link`), a staged folder, or what was moved there from `from`. `uid` is whose it was then.
 */
type Placed = { id: string; name: string; uid: number; link?: true; from?: string };

/** What `album add --create` or `album move --create` put in the album it made, for `album undo`. */
export type AlbumStep = { placed: Placed[]; journal: { user: string; id: string }[] };

/**
 * One record. An album's: the uid of who made it, the ids of the files of theirs they filed into it, and
 * the step that made it, which an album `staging promote` made has none of. A journal entry's: the uid of the
 * staging area's owner, and the ids of the files filed, with what the folders among them held, and of what was stored
 * under them (`under`), that were theirs. `at` is when it was written, which archive up to 0.22.22 left out.
 * `filing` is what the entry said, which archive up to 0.22.22 left out too. `kept`: the area's owner was the
 * default owner, so whose the files were is not recorded.
 */
type FiledRecord = { uid: number; at?: number; files: string[]; under?: string[]; step?: AlbumStep; filing?: Filing; kept?: true };

/** What the journal entry of a filing said when it was made: the digest of its body, the album filed into, and that album again when the filing made it. */
export type Filing = { digest: string; albums: string[]; created: string[] };

/** What a new album has beside its files: `files/` itself, and the links to its labels and other relations. */
const FILES_DIR = 'files';
export const RELATIONS_DIR = 'relations';

/**
 * The library's default owner as the system's own settings and accounts name them; `access`'s uid when
 * they name none. Nothing of the caller's environment enters, since it decides what they may take.
 */
export const defaultOwnerOf = async (vfs: Vfs, access: Access): Promise<number> => (await resolveDefaultOwnership({ sys: { vfs } }, access)).uid;

/** Write the record of the node `id`. */
const writeRecord = async (vfs: Vfs, id: string, record: FiledRecord): Promise<void> => {
  const own = { uid: ADMIN_ACCESS.uid, gid: ADMIN_ACCESS.gid };
  let at: string = FILED_ROOT[0];
  for (const name of FILED_ROOT.slice(1)) {
    await vfs.ensure(ADMIN_ACCESS, 'directory', at, name, { props: { ...own, mode: name === 'filed' ? 0o700 : 0o755 } });
    at = `${at}/${name}`;
  }
  await vfs.ensure(ADMIN_ACCESS, 'file', FILED_PATH, id, { props: { ...own, mode: 0o600, tier: 'db' }, attrs: { mimetype: 'application/json' } });
  await vfs.rewrite(ADMIN_ACCESS, `${FILED_PATH}/${id}`, () => JSON.stringify(record));
};

/** Those of `files` (node ids) that are `uid`'s now: one of someone else's that lay in staging is no one's to be given. */
const ownedBy = async (vfs: Vfs, uid: number, files: string[]): Promise<string[]> => {
  const nodes = await vfs.getNodesByIds({ ...ADMIN_ACCESS, seesHidden: true }, files);
  return files.filter((id) => nodes.get(id)?.props.uid === uid);
};

/** The body of a journal entry whose plan is `plan`. */
export const planBody = (plan: StagingUndoPlan): string => JSON.stringify(plan);

const digestOf = async (body: string): Promise<string> =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(body)))].map((byte) => byte.toString(16).padStart(2, '0')).join('');

/**
 * Record which of `files`, about to be filed out of `user`'s staging area, and of what is stored under
 * them are its owner's, for the undo of the journal entry whose node is `entry`: once filed they may become the
 * library's default owner's. What a folder holds, whosever it is, is recorded as files are. Not needed while that is the area's owner.
 * With them, what the entry says: its `plan`, and the album filed into (`album`), if it is there yet
 * (`recordMade`). One that cannot be written leaves the files the undo brings back to an administrator
 * (`staging-owner-repair`), so it fails nothing.
 */
export const recordFiling = async (
  cmd: Command,
  user: string,
  entry: string,
  plan: Extract<StagingUndoPlan, { kind: 'filed' }>,
  album?: { id: string; created: boolean },
): Promise<void> => {
  const { vfs } = cmd.sys;
  const at = Date.now();
  const files = plan.moves;
  try {
    const { uid } = (await vfs.get(cmd.access, stagingRoots(user).homePath)).props;
    // An administrator's own area: whoever undoes there has the authority anyway.
    if (uid === ADMIN_ACCESS.uid) return;
    const filing: Filing = { digest: await digestOf(planBody(plan)), albums: album ? [album.id] : [], created: album?.created ? [album.id] : [] };
    if ((await defaultOwnerOf(vfs, cmd.access)) === uid) {
      await writeRecord(vfs, entry, { uid, at, files: [], filing, kept: true });
      return;
    }
    const reader: Access = { ...ADMIN_ACCESS, seesHidden: true };
    const theirs: string[] = [];
    const under: string[] = [];
    const inFolders = new Set<string>();
    for (let start = 0; start < files.length; start += PAGE) {
      const page = files.slice(start, start + PAGE);
      const nodes = await vfs.getNodesByIds(reader, page.map((file) => file.id));
      const own = page.filter((file) => nodes.get(file.id)?.props.uid === uid);
      for (const file of own) theirs.push(file.id);
      const level = own.filter((file) => nodes.get(file.id)!.type !== 'directory').map((file) => file.from);
      const folders = page.filter((file) => nodes.get(file.id)?.type === 'directory' && nodes.get(file.id)!.props.softlink === undefined).map((file) => file.from);
      while (folders.length > 0) {
        const some = folders.splice(-LISTED_AT_ONCE);
        const listings = await vfs.childrenMany(reader, some, { all: true, follow: false });
        listings.forEach((listing, i) => {
          for (const { name, node } of listing.status === 'fulfilled' ? listing.value : []) {
            // A node can hang in several folders, itself included.
            if (node.props.softlink !== undefined || inFolders.has(node.id)) continue;
            inFolders.add(node.id);
            const path = join(some[i], name);
            if (node.type === 'directory') folders.push(path);
            if (node.props.uid !== uid) continue;
            theirs.push(node.id);
            if (node.type !== 'directory') level.push(path);
          }
        });
      }
      while (level.length > 0) {
        const some = level.splice(-LISTED_AT_ONCE);
        const listings = await vfs.childrenMany(reader, some, { all: true, follow: false });
        listings.forEach((listing, i) => {
          for (const { name, node } of listing.status === 'fulfilled' ? listing.value : []) {
            if (node.props.uid !== uid) continue;
            under.push(node.id);
            if (node.props.softlink === undefined) level.push(join(some[i], name));
          }
        });
      }
    }
    await writeRecord(vfs, entry, { uid, at, files: theirs, under, filing });
  } catch {
    // An administrator gives them back.
  }
};

/** Add the album `album` (its id), which the filing whose journal entry's node is `entry` made, to that filing's record. */
export const recordMade = async (vfs: Vfs, entry: string, album: string): Promise<void> => {
  try {
    const record = await recordOf(vfs, entry);
    if (record?.filing) await writeRecord(vfs, entry, { ...record, filing: { ...record.filing, albums: [album], created: [album] } });
  } catch {
    // An administrator's undo leaves the album, empty.
  }
};

/**
 * Record that the caller filed `files` (node ids), of which those that are theirs count, into the new
 * album `album` (its id), before it is handed over: when it may go to a default owner who is someone
 * else, or whenever it was made by `step`. Drops the records of albums and journal entries that are no
 * more. An album made by anyone else has none, nor one left from when its group was an album before. A
 * record that cannot be written leaves only the album's undo to an administrator, so it fails nothing.
 */
export const recordFiled = async (cmd: Command, album: string, files: string[], step?: AlbumStep): Promise<void> => {
  const { vfs } = cmd.sys;
  try {
    // A group of someone else's that lay in the caller's staging area is no more theirs as an album.
    const theirs = (await ownedBy(vfs, cmd.access.uid, [album])).length === 1;
    if (!theirs || (!step && (isAdmin(cmd.access) || (await defaultOwnerOf(vfs, cmd.access)) === cmd.access.uid))) {
      if (await vfs.exists(ADMIN_ACCESS, `${FILED_PATH}/${album}`)) await vfs.unlink(ADMIN_ACCESS, `${FILED_PATH}/${album}`, FILED_PATH);
      return;
    }
    await writeRecord(vfs, album, { uid: cmd.access.uid, at: Date.now(), files: await ownedBy(vfs, cmd.access.uid, files), ...(step ? { step } : {}) });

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

/** The record of the node `id`; one that cannot be read is none. */
const recordOf = async (vfs: Vfs, id: string): Promise<FiledRecord | undefined> => {
  const path = `${FILED_PATH}/${id}`;
  if (!NODE_ID.test(id) || !(await vfs.exists(ADMIN_ACCESS, path))) return undefined;
  try {
    const handle = await vfs.open(ADMIN_ACCESS, path, { mode: 'r' });
    try {
      return JSON.parse(await new Response(handle.readable).text()) as FiledRecord;
    } finally {
      await handle.close();
    }
  } catch {
    return undefined;
  }
};

/**
 * What the server recorded of the filing out of `uid`'s staging area whose journal entry's node is `entry`, as long as the entry's
 * `body` is what it was then. Undefined for one written since, by whoever may write the entry, and for
 * a filing by archive up to 0.22.22.
 */
export const filingOf = async (vfs: Vfs, uid: number, entry: string, body: string): Promise<Filing | undefined> => {
  const record = await recordOf(vfs, entry);
  const filing = record?.uid === uid ? record.filing : undefined;
  return filing?.digest === await digestOf(body) ? filing : undefined;
};

/** The record of the node `id`, when it is the caller's. */
export const filedByCaller = async (vfs: Vfs, access: Access, id: string): Promise<FiledRecord | undefined> => {
  const record = await recordOf(vfs, id);
  return record?.uid === access.uid ? record : undefined;
};

/** The ids of what who made the album `id` put in it, content whatever its name. */
export const contentOf = async (vfs: Vfs, id: string): Promise<Set<string>> => {
  const record = await recordOf(vfs, id);
  return new Set([...record?.files ?? [], ...(record?.step?.placed ?? []).map((each) => each.id)]);
};

/**
 * The ids of the files, and of what was stored under them, that were `uid`'s when they were filed, by
 * the records of the nodes `ids`: a journal entry and the albums it made. Undefined when none of them has
 * a record: a filing by archive up to 0.22.22, which recorded only the files of a new album, or one made
 * while its owner was the default owner. When a file is in several, the first of `ids` says when it was filed.
 */
export const filedBy = async (vfs: Vfs, uid: number, ids: string[]): Promise<Filed | undefined> => {
  const records = (await Promise.all(ids.map((id) => recordOf(vfs, id)))).filter((record) => record !== undefined && !record.kept) as FiledRecord[];
  return records.length === 0 ? undefined : filedIn(records, uid);
};

/** What `records` say was `uid`'s when it was filed; when a file is in several, the first says when that was. */
const filedIn = (records: FiledRecord[], uid: number): Filed => {
  const filed: Filed = { files: new Map(), under: new Set() };
  for (const record of records.filter((each) => each.uid === uid)) {
    for (const id of record.files) if (!filed.files.has(id)) filed.files.set(id, record.at ?? decodeTime(id));
    for (const id of record.under ?? []) filed.under.add(id);
  }
  return filed;
};

/** Records read at a time. */
const RECORDS_AT_ONCE = 100;

/**
 * What any record says was `uid`'s when it was filed: for what an undo that was cut off left in their
 * staging area. A record goes once its entry is undone and all it names is given back, so these are of filings that
 * stand. When a file is in several, the latest says when it was filed.
 */
export const everFiledBy = async (vfs: Vfs, uid: number): Promise<Filed> => {
  const ids = (await vfs.exists(ADMIN_ACCESS, FILED_PATH)) ? (await vfs.children(ADMIN_ACCESS, FILED_PATH, { attrs: [], all: true })).map((child) => child.name) : [];
  const records: FiledRecord[] = [];
  for (let start = 0; start < ids.length; start += RECORDS_AT_ONCE) {
    const read = await Promise.all(ids.slice(start, start + RECORDS_AT_ONCE).map((id) => recordOf(vfs, id)));
    records.push(...read.filter((record) => record?.uid === uid) as FiledRecord[]);
  }
  return filedIn(records.sort((a, b) => (b.at ?? 0) - (a.at ?? 0)), uid);
};

/** Drop the record of the node `id`, undone by the caller: whose it is, or an administrator. */
export const forgetFiled = async (vfs: Vfs, access: Access, id: string): Promise<void> => {
  if (!NODE_ID.test(id)) return;
  const path = `${FILED_PATH}/${id}`;
  if (isAdmin(access) ? await vfs.exists(ADMIN_ACCESS, path) : await filedByCaller(vfs, access, id)) await vfs.unlink(ADMIN_ACCESS, path, FILED_PATH);
};

/** An undo to take an album back for: what of it `takeBack` checks. */
type Undoing = {
  moves: { id: string; from: string }[];
  /** The ids of the moves whose file or folder is where the decision put it. */
  inPlace: ReadonlySet<string>;
  /** Where each file is now, by id. */
  now: ReadonlyMap<string, string>;
  /** Where the group that became the album goes back to. */
  group?: string;
};

/** A node to give to another owner, where it is. */
type Given = { path: string; node: Pick<Node, 'id'> };

/** Set `props` on each of `given` as `writer`, the server, while it is still what is at its path. */
const giveAll = async (vfs: Vfs, writer: Access, given: Given[], props: Partial<Pick<Node['props'], 'uid' | 'gid' | 'mode' | 'acl'>>): Promise<void> => {
  const ids = new Set(given.map((each) => each.node.id));
  const guard = (node: Node) => {
    if (!ids.has(node.id)) throw new Error('something else is there now');
  };
  const settled = await vfs.updateMany(writer, given.map((each) => each.path), { follow: false, props, guard });
  const failed = settled.find((outcome) => outcome.status === 'rejected');
  if (failed) throw failed.reason;
};

/** An album taken back for an undo. */
type TakenBack = {
  /** The ids of the files the caller filed into it, so an undo cut off and run again still knows which to give back whole. */
  files: Set<string>;
  /** Give the album, if it is still there, and what is still in it back to who had them, the album shared as it was. */
  handBack: () => Promise<void>;
};

/**
 * Give the caller back the new album `id`, at `path`, which they made and may only look at since it
 * became the library's default owner's: the album and the files they filed, for an undo to move with
 * the caller's own authority. Nothing is given when the caller may write the album. What is stored under
 * the files stays as it is, for `giveBack`, and so does whose anything else put there is.
 *
 * The undo's plan is a file the caller may write, so it alone gives them nothing: the server's record
 * must name them and everything in the album (`recordFiled`). Throws, with nothing changed, unless
 *
 * - the album and the files filed are the default owner's or the caller's, readable to the caller, not
 *   hidden and nowhere else, and the album holds nothing but these and what else the caller put there,
 *   as it was then;
 * - everything the undo moves is in the album under the name it was put there with, or back already,
 *   and all there is when a group became the album;
 * - each place the undo puts something back in is free, so nothing is left half-way.
 */
export const takeBack = async (cmd: Command, id: string, path: string, undoing: Undoing): Promise<TakenBack> => {
  const { vfs } = cmd.sys;
  const { access } = cmd;
  const nothing = () => Promise.resolve();
  if (isAdmin(access)) return { files: new Set(), handBack: nothing };
  if (verifyAccess(access, (await vfs.get(access, path)).props, 'w')) return { files: new Set((await filedByCaller(vfs, access, id))?.files), handBack: nothing };

  const writer: Access = { ...access, admin: true, seesHidden: true };
  const defaultOwner = await defaultOwnerOf(vfs, access);
  const owners = [access.uid, defaultOwner];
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
    const placed = new Map(record.step?.placed.map((each) => [each.id, each]));
    const undone = new Set(undoing.moves.map((move) => move.id));
    const beside: { path: string; node: Node }[] = [];
    const files: { path: string; node: Node }[] = [];
    const held = new Set<string>();
    const take = (at: string, node: Node) => {
      // A group that became the album goes back whole; an album made otherwise may keep what another undo takes out.
      if ((undoing.group !== undefined || undone.has(node.id)) && !undoing.inPlace.has(node.id)) throw refuse();
      const put = placed.get(node.id);
      if (put) {
        const { uid, mode } = node.props;
        const closed = node.props.softlink === undefined && !verifyAccess(access, node.props, 'r');
        if (uid !== put.uid || basename(at) !== put.name || closed || (isHiddenMode(mode) && access.seesHidden !== true)) throw refuse();
      } else {
        if (node.type !== 'file' || node.props.softlink !== undefined || !filed.has(node.id) || !theirs(node)) throw refuse();
        files.push({ path: at, node });
      }
      held.add(node.id);
    };
    for (const { name, node } of await vfs.children(writer, path, { all: true })) {
      const at = `${path}/${name}`;
      const isFolder = node.type === 'directory' && node.props.softlink === undefined;
      const isLink = node.props.softlink !== undefined && NON_MEMBER_LINK_NAMES.includes(name);
      if (placed.has(node.id) || filed.has(node.id)) take(at, node);
      else if (isLink || name === PROFILE_NAME || (isFolder && (name === FILES_DIR || name === RELATIONS_DIR))) {
        if (owners.includes(node.props.uid) || (isFolder && name === RELATIONS_DIR)) beside.push({ path: at, node });
        if (isFolder) {
          for (const child of await vfs.children(writer, at, { all: true })) {
            if (name === FILES_DIR) take(`${at}/${child.name}`, child.node);
            else if (child.node.props.softlink === undefined) throw refuse();
          }
        }
      } else take(at, node);
    }
    if (undoing.moves.some((move) => !held.has(move.id) && undoing.now.get(move.id) !== move.from)) throw refuse();
    const parents = await vfs.getParentLinksByIds(writer, files.map((file) => file.node.id));
    if (files.some((file) => (parents.get(file.node.id)?.length ?? 0) > 1)) throw refuse();

    const back = [...undoing.moves.filter((move) => held.has(move.id)).map((move) => move.from), ...(undoing.group !== undefined ? [undoing.group] : [])];
    for (const folder of new Set([dirname(path), ...back.map((to) => dirname(to))])) await assertMayChange(folder);
    for (const to of back) if (await vfs.exists(writer, to, { follow: false })) throw new Error(`${to} is there again: move it away to undo this`);

    // The album last, so an undo cut off here finds it still to take back.
    const within = [...files, ...beside];
    for (const given of [within, [{ path, node: album }]]) await giveAll(vfs, writer, given, { uid: access.uid });
    return {
      files: filed,
      handBack: async () => {
        const taken = within.filter(({ node }) => node.props.uid !== access.uid).map(({ node }) => node);
        const now = await vfs.resolveIdPaths(writer, [id, ...taken.map((node) => node.id)]);
        const at = now.get(id)?.[0];
        if (at === undefined) return;
        for (const uid of new Set(taken.map((node) => node.props.uid))) {
          const still = taken.flatMap((node) => {
            const inside = node.props.uid === uid ? now.get(node.id)?.find((one) => one.startsWith(`${at}/`)) : undefined;
            return inside === undefined ? [] : [{ path: inside, node }];
          });
          await giveAll(vfs, writer, still, { uid });
        }
        const { uid, gid, mode, acl } = album.props;
        await giveAll(vfs, writer, [{ path: at, node: album }], { uid, gid, mode, acl: acl ?? [] });
      },
    };
  });
};
