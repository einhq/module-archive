/**
 * Whose the files of a staging area are: always its owner's, whose home it lies in. Filing into a
 * new album gives the files to the library's default owner, so one that comes back has to be given
 * back, with everything stored under it: a file its owner may not change can be neither filed nor discarded.
 * The undo of a filing does so by the audit trail. What the undo of one by archive up to 0.22.23 left when it was cut off,
 * `staging init` gives back (`giveBack`), as far as a record of the server's says it was theirs (`everFiledBy`). What has no
 * record an administrator gives them (`staging-owner-repair`).
 *
 * Who made the album may only look at it when the default access says so. The server records who made
 * it and what they put in it (`recordFiled`); an undo then takes the album back for them as long
 * as it is as they made it (`takeBack`).
 */
import type { StagedAccess } from '@archive/staging/api';
import { ADMIN_ACCESS, type Command, isAdmin, isHiddenMode, type Node, resolveDefaultOwnership, verifyAccess } from '@ein/client';
import { withAlbumLock } from '@archive/media/album-lock';
import { PROFILE_NAME } from '@archive/media/album-profile';
import { NON_MEMBER_LINK_NAMES } from '@archive/media/types';
import { sweepLeft } from '@archive/staging/left-groups';
import { READER } from '@archive/staging/trail';
import { dropServerRecord, readServerRecord, recordsPath, sweepServerRecords, writeServerRecord } from '@archive/staging/server-records';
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
export const SHARED_BITS = 0o077;

/** Entries read from a folder per page. */
const PAGE = 1000;

/** Nodes whose moves are read from the audit trail at a time. */
const TRAILS_AT_ONCE = 8;

/** Moves of one node read from the audit trail; one moved as often counts as brought from elsewhere. */
const MOVES_READ = 100;

/**
 * The mode of a node stored under a file shared as `shared`: its own owner's bits, and the group's
 * and everyone's as the file has them, with the right to enter a directory wherever they may read it.
 */
export const modeUnder = (node: Node, shared: number): number => {
  const bits = shared & SHARED_BITS;
  return (node.props.mode & ~SHARED_BITS) | bits | (node.type === 'directory' ? (bits & 0o044) >> 2 : 0);
};

/**
 * What the server's records say was a member's when it was filed: the files, each with when that was
 * (when the file was made, if the record does not say), and what was stored under them (`under`), by node id.
 * What a filed folder held counts as filed itself.
 */
export type Filed = { files: Map<string, number>; under: Set<string> };

/** One node's change: where it is, which node that must be, and what to set on it. */
export type Change = { path: string; id: string; props: Partial<Pick<Node['props'], 'uid' | 'gid' | 'mode' | 'acl'>> };

/**
 * Make `changes` as `writer`, the server, those with the same props together. A path may lie where a
 * member can put something else at it, so each write is refused unless one of `changes`' nodes is
 * there. Answers one result per change, in order.
 */
export const changeEach = async (vfs: Vfs, writer: Access, changes: Change[]): Promise<PromiseSettledResult<Node>[]> => {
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
 * A folder is given back alone, without what is in it. The server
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
 * Where the server records who filed what, a file per new album, named by its node id, and per journal entry of a filing
 * by archive 0.22.22 and 0.22.23. It is the administrator's alone: what it says decides whose an album or a file
 * may become, so no member may write it.
 */
const FILED = 'filed';
const FILED_PATH = recordsPath(FILED);

/**
 * What else than filed files the maker of a new album put in it, whose owner that does not change: a
 * link made there (`link`), a staged folder, or what was moved there from `from`. `uid` is whose it was then.
 */
type Placed = { id: string; name: string; uid: number; link?: true; from?: string };

/** What `album add --create` or `album move --create` put in the album it made, for `album undo`. */
export type AlbumStep = { placed: Placed[]; journal: { user: string; id: string }[] };

/**
 * One record. An album's: the uid of who made it, the ids of the files of theirs they filed into it, and
 * the step that made it, which an album `staging promote` made has none of. `at` is when it was written, which archive up
 * to 0.22.22 left out.
 *
 * A journal entry's, which archive up to 0.22.23 wrote: the uid of the staging area's owner, and the ids of the files filed,
 * with what the folders among them held, and of what was stored under them (`under`), that were theirs. `filing` is what the
 * entry said. `kept`: the area's owner was the default owner, so whose the files were is not recorded.
 */
export type FiledRecord = { uid: number; at?: number; files: string[]; under?: string[]; step?: AlbumStep; filing?: Filing; kept?: true };

/** What the journal entry of a filing by archive 0.22.23 said when it was made: the digest of its body, the album filed into, and that album again when the filing made it. */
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
const writeRecord = (vfs: Vfs, id: string, record: FiledRecord): Promise<void> => writeServerRecord(vfs, FILED, id, record);

/** Those of `files` (node ids) that are `uid`'s now: one of someone else's that lay in staging is no one's to be given. */
const ownedBy = async (vfs: Vfs, uid: number, files: string[]): Promise<string[]> => {
  const nodes = await vfs.getNodesByIds({ ...ADMIN_ACCESS, seesHidden: true }, files);
  return files.filter((id) => nodes.get(id)?.props.uid === uid);
};

/**
 * Record that the caller filed `files` (node ids), of which those that are theirs count, into the new
 * album `album` (its id), before it is handed over: when it may go to a default owner who is someone
 * else, or whenever it was made by `step`. Drops the records of albums and journal entries that are no
 * more. An album made by anyone else has none, nor one left from when its group was an album before. What
 * fails here fails nothing else, and is said in the server's log: without its record, `album undo` refuses
 * the album, and only an administrator undoes a filing that made it the default owner's.
 */
export const recordFiled = async (cmd: Command, album: string, files: string[], step?: AlbumStep): Promise<void> => {
  const { vfs } = cmd.sys;
  try {
    // A group of someone else's that lay in the caller's staging area is no more theirs as an album.
    const theirs = (await ownedBy(vfs, cmd.access.uid, [album])).length === 1;
    if (!theirs || (!step && (isAdmin(cmd.access) || (await defaultOwnerOf(vfs, cmd.access)) === cmd.access.uid))) {
      await dropServerRecord(vfs, FILED, album);
    } else {
      await writeRecord(vfs, album, { uid: cmd.access.uid, at: Date.now(), files: await ownedBy(vfs, cmd.access.uid, files), ...(step ? { step } : {}) });
    }
  } catch (error) {
    console.error(`staging: who made the album ${album} and what they put in it could not be recorded, for its undo:`, error);
  }
  try {
    await sweepLeft(vfs);
    await sweepServerRecords(vfs, FILED);
  } catch (error) {
    console.error('staging: the records of what is gone could not be dropped:', error);
  }
};

/**
 * Record what the caller put in the new album `album` (its id) at `path`: of the files `ids` those they
 * filed, their own alone, which an undo gives back to them, and beside them whatever else of `ids` is
 * there and their own links to the paths `linked`, which stay whose they are.
 */
export const recordMade = async (
  cmd: Command,
  { id: album, path }: { id: string; path: string },
  { ids, linked, journal }: { ids: ReadonlySet<string>; linked: ReadonlySet<string>; journal: AlbumStep['journal'] },
): Promise<void> => {
  const children = await cmd.sys.vfs.children(cmd.access, path);
  const isFiled = (node: Node) => ids.has(node.id) && node.type === 'file' && node.props.uid === cmd.access.uid;
  const isLinked = ({ softlink, uid }: Node['props']) => softlink !== undefined && linked.has(softlink) && uid === cmd.access.uid;
  const placed = children.filter(({ node }) => (ids.has(node.id) && !isFiled(node)) || isLinked(node.props));
  await recordFiled(cmd, album, children.filter(({ node }) => isFiled(node)).map(({ node }) => node.id), {
    placed: placed.map(({ name, node }) => ({ id: node.id, name, uid: node.props.uid, ...(ids.has(node.id) ? {} : { link: true as const }) })),
    journal,
  });
};

/**
 * Note in the caller's record of the album `album` (its id) that they took the links `unlinked` out of it and put
 * `linked` in, so that it is still known to be as they made it. Without a record of theirs there is nothing to note.
 */
export const recordRelinked = async (
  { sys: { vfs }, access }: Command,
  album: string,
  unlinked: ReadonlySet<string>,
  linked: { id: string; name: string }[],
): Promise<void> => {
  const record = await filedByCaller(vfs, access, album);
  if (!record?.step) return;
  const placed = [...record.step.placed.filter((each) => !unlinked.has(each.id)), ...linked.map(({ id, name }) => ({ id, name, uid: access.uid, link: true as const }))];
  await writeRecord(vfs, album, { ...record, step: { ...record.step, placed } });
};

/** The record of the node `id`; one that cannot be read is none. */
export const recordOf = (vfs: Vfs, id: string): Promise<FiledRecord | undefined> => readServerRecord<FiledRecord>(vfs, FILED, id);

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

/** What `records` say was `uid`'s when it was filed; when a file is in several, the first says when that was. */
export const filedIn = (records: FiledRecord[], uid: number): Filed => {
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
 * What a record of a filing by archive up to 0.22.23 says was `uid`'s when it was filed: for what an undo that was cut off
 * left in their staging area. A record goes once its entry is undone and all it names is given back, so these are of filings that
 * stand. When a file is in several, the latest says when it was filed. The record of an album made since counts for nothing here:
 * an undo by the audit trail gives back all a file had when it is run again, as long as nobody else changed it meanwhile.
 */
export const everFiledBy = async (vfs: Vfs, uid: number): Promise<Filed> => {
  const ids = (await vfs.exists(ADMIN_ACCESS, FILED_PATH)) ? (await vfs.children(ADMIN_ACCESS, FILED_PATH, { attrs: [], all: true })).map((child) => child.name) : [];
  const records: FiledRecord[] = [];
  for (let start = 0; start < ids.length; start += RECORDS_AT_ONCE) {
    const read = await Promise.all(ids.slice(start, start + RECORDS_AT_ONCE).map((id) => recordOf(vfs, id)));
    // Of a journal entry, or of an album by archive 0.22.22, which kept none of the entry.
    records.push(...read.filter((record) => record?.uid === uid && (record.filing !== undefined || record.at === undefined)) as FiledRecord[]);
  }
  return filedIn(records.sort((a, b) => (b.at ?? 0) - (a.at ?? 0)), uid);
};

/** Drop the record of the node `id`, undone by the caller: whose it is, or an administrator. */
export const forgetFiled = async (vfs: Vfs, access: Access, id: string): Promise<void> => {
  if (isAdmin(access) || await filedByCaller(vfs, access, id)) await dropServerRecord(vfs, FILED, id);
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
 * the caller's own authority. Nothing is given when the caller may write the album and its `files/`. What is stored under
 * the files stays as it is, for `giveBack`, and so does whose anything else put there is.
 *
 * An undo may go by a plan the caller may write, so it alone gives them nothing: the server's record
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
  // A promote cut off while it handed the album over may have given its `files/` alone.
  const folders = [
    await vfs.get(access, path),
    ...(await vfs.children(READER, path, { all: true })).flatMap(({ name, node }) => name === FILES_DIR && node.type === 'directory' ? [node] : []),
  ];
  if (folders.every((folder) => verifyAccess(access, folder.props, 'w'))) return { files: new Set((await filedByCaller(vfs, access, id))?.files), handBack: nothing };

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
