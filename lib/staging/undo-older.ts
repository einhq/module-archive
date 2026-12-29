/**
 * Undoing a filing or a discard by archive up to 0.22.23, whose writes have no decision id, by the plan in its
 * journal entry (`StagingUndoPlan`): files filed into the library move back to where they were staged, files
 * discarded come back out of the trash, and the suggested groups they left get them back. Later ones go by the
 * audit trail (`undoByTrail`, `undoDiscard`). This file goes, with what only it uses, once no supported version
 * can have made such an entry (EIN-2572).
 *
 * Paths in a plan are history: each file is found again by its node id, and only one still where
 * the decision put it moves back, in an album that may have another slug since; one moved since
 * stays where it is and is reported.
 *
 * An entry lies in its owner's home, so its plan proves nothing. Archive 0.22.23 also wrote down, where no member can
 * write, whose the files of a filing were (`filedBy`) and what its entry said (`filingOf`): a member is given back
 * only what that names, and only by the plan it names does an administrator's undo of someone else's
 * entry go with the administrator's authority.
 */
import type { SharedAlike, StagedAccess, StagingJournalAttrs, StagingUndoPlan } from '@archive/staging/api';
import type { TrashRestoreResult } from '@ein/api';
import { recordPaths } from '@archive/staging/duplicates';
import { type Access, type Command, isAdmin, isHiddenMode, MODE_HIDDEN, type Node, shq, verifyAccess } from '@ein/client';
import { basename, dirname, join, resolve } from '@std/path';
import { COVER_LINK_NAME, freeLinkName, linkSpec } from '@archive/staging/auto-album';
import { takenNames } from '@archive/sources';
import {
  type Change,
  changeEach,
  defaultOwnerOf,
  type Filed,
  filedByCaller,
  filedIn,
  type FiledRecord,
  type Filing,
  forgetFiled,
  giveBack,
  modeUnder,
  othersIn,
  PINNED_ATTR,
  recordOf,
  returnable,
  SHARED_BITS,
  takeBack,
} from '@archive/staging/ownership';
import { parseStagedPath, stagingRoots } from '@archive/staging/paths';
import { PROFILE_NAME } from '@archive/media/album-profile';
import { attrsFor, deleteIfEmpty, leaveLibrary, restoreGroups, type UndoOutcome, whereNow } from '@archive/staging/undo';

type Vfs = Command['sys']['vfs'];

const FILES_DIR = 'files';

/**
 * What undoing one did: besides `UndoOutcome`, of a filing the files that came back but are still the default owner's,
 * no record saying whose they were (`unowned`), those its record names that could not be given back (`held`), for which
 * the record is kept, and those that came back but could not be given their own sharing (`unshared`).
 */
type OlderOutcome = UndoOutcome & { unowned?: string[]; held?: string[]; unshared?: string[] };

/** Files and folders given back to their owner at a time. */
const GIVE_CHUNK = 1000;

/** The plan of a filing. */
type FiledPlan = Extract<StagingUndoPlan, { kind: 'filed' }>;

/** The digest of an entry's body, as the server's record of it has it. */
const digestOf = async (body: string): Promise<string> =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(body)))].map((byte) => byte.toString(16).padStart(2, '0')).join('');

/**
 * What the server recorded of the filing out of `uid`'s staging area whose journal entry's node is `entry`, as long as the entry's
 * `body` is what it was then. Undefined for one written since, by whoever may write the entry, and for
 * a filing by archive up to 0.22.22.
 */
const filingOf = async (vfs: Vfs, uid: number, entry: string, body: string): Promise<Filing | undefined> => {
  const record = await recordOf(vfs, entry);
  const filing = record?.uid === uid ? record.filing : undefined;
  return filing?.digest === await digestOf(body) ? filing : undefined;
};

/**
 * The ids of the files, and of what was stored under them, that were `uid`'s when they were filed, by
 * the records of the nodes `ids`: a journal entry and the albums it made. Undefined when none of them has
 * a record: a filing by archive up to 0.22.22, which recorded only the files of a new album, or one made
 * while its owner was the default owner. When a file is in several, the first of `ids` says when it was filed.
 */
const filedBy = async (vfs: Vfs, uid: number, ids: string[]): Promise<Filed | undefined> => {
  const records = (await Promise.all(ids.map((id) => recordOf(vfs, id)))).filter((record) => record !== undefined && !record.kept) as FiledRecord[];
  return records.length === 0 ? undefined : filedIn(records, uid);
};

/** One sharing as a key: its group, the bits of its mode in `bits`, and its access list. */
const sharingKey = ({ gid, mode, acl }: StagedAccess, bits: number): string => JSON.stringify([gid, mode & bits, acl ?? []]);

/** Whether only its owner may do anything with what is shared so. */
const isPrivate = ({ mode, acl }: StagedAccess): boolean => (mode & SHARED_BITS) === 0 && !acl?.length;

/** Whether `a` and `b` have the same sharing, their owners' bits included, whether hidden or not. */
const isSharedAlike = (a: StagedAccess, b: StagedAccess): boolean => sharingKey(a, ~MODE_HIDDEN) === sharingKey(b, ~MODE_HIDDEN);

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
const shareInsideAgain = async (cmd: Command, back: Back[], inside: SharedAlike[], given: ReadonlySet<string>): Promise<void> => {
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

/** Where a file filed to `to` is while it stays there, its album being at `album` now: in its `files/`, or in the album itself. */
const filedAt = (to: string, album: string): string => `${album}${basename(dirname(to)) === FILES_DIR ? `/${FILES_DIR}` : ''}/${basename(to)}`;

/** Those of `moves` whose file is still where it was filed, `now` saying where each is and `albums` (ids) being those filed into: `to` is where that is now. */
const stillFiled = async (vfs: Vfs, access: Access, moves: FiledPlan['moves'], now: Map<string, string>, albums: string[]): Promise<FiledPlan['moves']> => {
  const filedInto = [...(await whereNow(vfs, access, albums)).values()];
  return moves.flatMap((move) => {
    const at = now.get(move.id);
    return at !== undefined && (at === move.to || filedInto.some((album) => at === filedAt(move.to, album))) ? [{ ...move, to: at }] : [];
  });
};

/**
 * Those of `moves`, back where they were staged, whose node in `nodes` still has the sharing filing gave it: that of
 * the folder of an album it was filed into (`albums`, ids), as that is shared now. Left out are a softlink, which archive
 * up to 0.22.23 filed with its own sharing; a file that has its earlier sharing already; one hidden though neither it nor
 * that folder was, which somebody hid since; and one pinned and closed to all but its owner, as making it private leaves it.
 */
const sharedAsFiled = async (vfs: Vfs, access: Access, moves: FiledPlan['moves'], nodes: Map<string, Node>, albums: string[]): Promise<FiledPlan['moves']> => {
  if (moves.length === 0) return [];
  const filedInto = [...(await whereNow(vfs, access, albums)).values()];
  const foldersOf = (move: FiledPlan['moves'][number]) => [move.to, ...filedInto.map((album) => filedAt(move.to, album))].map((path) => dirname(path));
  const sharing = new Map<string, Node['props'] | undefined>();
  for (const folder of new Set(moves.flatMap(foldersOf))) sharing.set(folder, await vfs.get(access, folder).then((node) => node.props, () => undefined));
  return moves.filter((move) => {
    const node = nodes.get(move.id);
    if (!node || node.props.softlink !== undefined) return false;
    if (node.attrs[PINNED_ATTR] === true && isPrivate(node.props)) return false;
    const isHidden = isHiddenMode(node.props.mode);
    if (node.type === 'file' && isSharedAlike(node.props, move) && isHidden === isHiddenMode(move.mode)) return false;
    return foldersOf(move).some((folder) => {
      const shared = sharing.get(folder);
      return shared !== undefined && isSharedAlike(node.props, shared) && (!isHidden || isHiddenMode(move.mode) || isHiddenMode(shared.mode));
    });
  });
};

/**
 * Where the files are that undoing `plan` would move and `owner`, whose staging area it is, may not move
 * themselves. Those in an album of `made` (ids) that the server knows they made are left out: whether
 * they get it back is `takeBack`'s to say.
 */
const closedToOwner = async (vfs: Vfs, access: Access, owner: Access, plan: FiledPlan, made: string[], albums: string[]): Promise<string[]> => {
  const now = await whereNow(vfs, access, plan.moves.map((move) => move.id));
  const back = await stillFiled(vfs, access, plan.moves, now, albums);
  const theirs: string[] = [];
  for (const [id, path] of await whereNow(vfs, access, plan.group ? [...made, plan.group.id] : made)) {
    if (await filedByCaller(vfs, owner, id)) theirs.push(`${path}/`);
  }
  const nodes = await vfs.getNodesByIds({ ...access, seesHidden: true }, back.map((move) => move.id));
  const open = new Map<string, boolean>();
  for (const dir of new Set(back.map((move) => dirname(move.to)))) {
    const props = await vfs.get(owner, dir).then((node) => node.props, () => undefined);
    open.set(dir, props !== undefined && verifyAccess(owner, props, 'w') && verifyAccess(owner, props, 'x'));
  }
  return back.filter((move) => {
    if (theirs.some((album) => move.to.startsWith(album))) return false;
    const props = nodes.get(move.id)?.props;
    return !props || !open.get(dirname(move.to)) || !verifyAccess(owner, props, 'w') || isHiddenMode(props.mode);
  }).map((move) => move.to);
};

/**
 * `plan` as the caller may undo it. The plan is a file in their own home, so that a group of theirs
 * became an album the default owner holds takes the server's record of them making it (`filedByCaller`).
 * Without one, as for an album archive up to 0.22.21 made, the album stays the default owner's: the
 * files leave it, the group is made again beside it, and the album is `created`, deleted once it is
 * empty, all with the caller's own authority.
 */
const undoable = async (cmd: Command, plan: FiledPlan, created: string[]): Promise<{ plan: FiledPlan; created: string[] }> => {
  const { vfs } = cmd.sys;
  const { group, ...rest } = plan;
  if (!group || isAdmin(cmd.access)) return { plan, created };
  const uid = (await vfs.getNodesByIds(cmd.access, [group.id])).get(group.id)?.props.uid;
  if (uid === cmd.access.uid || uid !== await defaultOwnerOf(vfs, cmd.access) || await filedByCaller(vfs, cmd.access, group.id)) return { plan, created };
  const { id, from, attrs, props, links } = group;
  return {
    plan: { ...rest, groups: [...plan.groups, { path: from, id, attrs, props, links, emptied: true, ...(links.length > 0 ? { cover: links[0].target } : {}) }] },
    created: [...created, id],
  };
};

/**
 * Undo a filing, by the plan of the journal entry whose node is `entry`: each file still where it was
 * filed moves back to its staged path, with the links to it following, gets its own sharing back, with what is in it, and
 * is its staging area's owner's again. A group that became the album (`plan.group`)
 * leaves the library (`leaveLibrary`) and moves back to where it was, as it was: its attrs and
 * props, shared with nobody, and its member links to the files that came back. The other groups get their members back (`restoreGroups`). An album the decision
 * made (`created`) is deleted once nothing is left in it; the albums filed into have their spans
 * refreshed.
 *
 * A file the default owner holds is given to the area's owner only when the server's record says it
 * was theirs (`filedBy`), and so is what a folder that comes back holds; another comes back as it is. An
 * administrator undoes an entry with no record by its plan, so for someone else only one the server knows
 * is as it was made (`undoOlder`).
 *
 * An album the decision made that the caller may only look at now is taken back for them first
 * (`takeBack`), or the undo refused with nothing changed. One that stays in the library,
 * for what another undo takes out or since this one failed, is given to its owner again.
 */
const undoFiled = async (cmd: Command, entry: string, asked: FiledPlan, madeThen: string[], albums: string[]): Promise<OlderOutcome> => {
  const { plan, created } = await undoable(cmd, asked, madeThen);
  const handBacks = new Map<string, () => Promise<void>>();
  try {
    return await undoFiling(cmd, entry, plan, created, albums, handBacks);
  } finally {
    // A group back in staging is the caller's own.
    const group = plan.group && (await whereNow(cmd.sys.vfs, cmd.access, [plan.group.id])).get(plan.group.id);
    for (const [id, handBack] of handBacks) if (id !== plan.group?.id || group !== plan.group.from) await handBack();
  }
};

/** `undoFiled`, with how each album taken back is given to its owner again put in `handBacks`. */
const undoFiling = async (
  cmd: Command,
  entry: string,
  plan: FiledPlan,
  created: string[],
  albums: string[],
  handBacks: Map<string, () => Promise<void>>,
): Promise<OlderOutcome> => {
  const { vfs } = cmd.sys;
  const now = await whereNow(vfs, cmd.access, plan.moves.map((move) => move.id));
  const back = await stillFiled(vfs, cmd.access, plan.moves, now, albums);
  const returning = new Set(back.map((move) => move.id));
  const made = plan.group ? [...created, plan.group.id] : created;
  const taken = new Set<string>();
  const allBack = plan.moves.length > 0 && plan.moves.every((move) => now.get(move.id) === move.from);
  for (const [id, path] of await whereNow(vfs, cmd.access, made)) {
    // Nothing is left to take out of it, so an album no record says is the caller's stays as it is.
    if (allBack && id !== plan.group?.id && !(await filedByCaller(vfs, cmd.access, id))) continue;
    const { files, handBack } = await takeBack(cmd, id, path, { moves: plan.moves, inPlace: returning, now, group: plan.group?.id === id ? plan.group.from : undefined });
    for (const file of files) taken.add(file);
    handBacks.set(id, handBack);
  }
  const stayed = plan.moves.filter((move) => now.has(move.id) && !returning.has(move.id) && now.get(move.id) !== move.from).map((move) => now.get(move.id)!);

  // Moved by an undo of this entry that was cut off before it gave them back whole: still the default owner's, or
  // still shared as the album is, as is one its filing shared and then did not move. A folder may be back as it was
  // before what it holds is its owner's again (`foldersBack`).
  const defaultOwner = await defaultOwnerOf(vfs, cmd.access);
  const areas = new Map<string, { uid: number; gid: number; filed?: Awaited<ReturnType<typeof filedBy>> }>();
  for (const user of new Set(plan.moves.map((move) => parseStagedPath(move.from)?.user))) {
    const home = user === undefined ? undefined : await vfs.get(cmd.access, stagingRoots(user).homePath).catch(() => undefined);
    if (user !== undefined && home) areas.set(user, { uid: home.props.uid, gid: home.props.gid, filed: await filedBy(vfs, home.props.uid, [entry, ...made]) });
  }
  const isRecorded = (move: { id: string; from: string }) => areas.get(parseStagedPath(move.from)?.user ?? '')?.filed?.files.has(move.id) === true;
  const wereMoved = plan.moves.filter((move) => now.get(move.id) === move.from);
  const readable = await vfs.getNodesByIds(cmd.access, wereMoved.map((move) => move.id));
  // Somebody else's in the area is theirs to share, whatever the album is.
  const areasOwn = wereMoved.filter((move) => {
    const node = readable.get(move.id);
    return node !== undefined && node.props.uid === areas.get(parseStagedPath(move.from)?.user ?? '')?.uid;
  });
  const asInAlbum = new Set(await sharedAsFiled(vfs, cmd.access, areasOwn, readable, albums));
  const earlier = wereMoved.filter((move) =>
    readable.has(move.id) && (taken.has(move.id) || asInAlbum.has(move) || (isRecorded(move) && readable.get(move.id)!.props.uid === defaultOwner))
  );
  const foldersBack = wereMoved.filter((move) => readable.get(move.id)?.type === 'directory' && !earlier.includes(move));

  const settled = await vfs.renameMany(cmd.access, back.map((move) => ({ from: move.to, to: move.from })), { failIfExists: true });
  const moved = [...back.filter((_, i) => settled[i].status === 'fulfilled'), ...earlier];
  stayed.push(...back.filter((_, i) => settled[i].status === 'rejected').map((move) => move.to));
  const unowned: string[] = [];
  const held: string[] = [];
  const unshared: string[] = [];
  if (moved.length > 0 || foldersBack.length > 0) {
    // One filed into a hidden album was hidden there with what it holds. Its owner or an administrator
    // shows it again; another's stays hidden, which is its owner's to change, and gets the rest back.
    const nodes = new Map(back.flatMap((move, i) => {
      const outcome = settled[i];
      return outcome.status === 'fulfilled' ? [[move.id, outcome.value.node] as const] : [];
    }));
    for (const [id, node] of readable) nodes.set(id, node);
    const hid = moved.filter((move) => !isHiddenMode(move.mode) && isHiddenMode(nodes.get(move.id)!.props.mode));
    const mine = hid.filter((move) => {
      const { props } = nodes.get(move.id)!;
      return props.softlink === undefined && (isAdmin(cmd.access) || props.uid === cmd.access.uid);
    });
    if (mine.length > 0) await cmd.execute(`access-set -L ${mine.map((move) => shq(move.from)).join(' ')} --unhide`);
    const others = new Set(hid.filter((move) => !mine.includes(move)).map((move) => move.id));
    // A softlink is hidden with what it leads to, and stays as that is now, which may just have been shown again.
    const links = moved.filter((move) => nodes.get(move.id)!.props.softlink !== undefined).map((move) => move.id);
    const linksNow = links.length > 0 ? await vfs.getNodesByIds({ ...cmd.access, admin: true, seesHidden: true }, links) : new Map<string, Node>();
    const modeOf = (move: typeof moved[number]) => {
      const link = linksNow.get(move.id);
      return link ? (move.mode & ~MODE_HIDDEN) | (link.props.mode & MODE_HIDDEN) : move.mode | (others.has(move.id) ? MODE_HIDDEN : 0);
    };
    // A new album gave the files to the library's default owner. The server gives those back to the
    // owner of the staging area they are in again, which the caller could not; as for the album
    // below, only what the default owner holds, or held until it was taken back, and only to the
    // caller or for an administrator. The plan is a file the caller may write, so the server's
    // records say which were that owner's (`filedBy`).
    const reclaimed = new Set<string>();
    for (const [user, { uid, gid, filed }] of areas) {
      if (uid === defaultOwner || (uid !== cmd.access.uid && !isAdmin(cmd.access))) continue;
      const here = moved.filter((move) => parseStagedPath(move.from)?.user === user);
      // By the plan alone only an administrator's own files, in their own area.
      const byPlan = isAdmin(cmd.access) && uid === cmd.access.uid;
      if (!filed && !byPlan) unowned.push(...here.filter((move) => nodes.get(move.id)!.props.uid === defaultOwner).map((move) => move.from));
      const theirs = here.filter((move) =>
        (filed ? filed.files.has(move.id) : byPlan) &&
        (nodes.get(move.id)!.props.uid === defaultOwner || (taken.has(move.id) && nodes.get(move.id)!.props.uid === uid))
      );
      // What a folder holds, which `shareInsideAgain` gives its own sharing.
      const inside = [];
      for (const move of filed ? [...here, ...foldersBack.filter((each) => parseStagedPath(each.from)?.user === user)] : []) {
        const node = nodes.get(move.id)!;
        if (node.type === 'directory' && node.props.softlink === undefined) {
          inside.push(...await othersIn(vfs, { ...cmd.access, admin: true, seesHidden: true }, move.from, { uid, gid }));
        }
      }
      const returning = [
        ...theirs.map((move) => ({ path: move.from, id: move.id, access: { mode: modeOf(move), gid: move.gid, acl: move.acl } })),
        ...(filed ? returnable(inside, filed, defaultOwner, cmd.access) : []),
      ];
      for (let start = 0; start < returning.length; start += GIVE_CHUNK) {
        const { given } = await giveBack(vfs, cmd.access, { uid, gid }, returning.slice(start, start + GIVE_CHUNK), filed);
        for (const path of given) reclaimed.add(path);
      }
      const recorded = [
        ...theirs.filter((move) => nodes.get(move.id)!.props.uid === defaultOwner).map((move) => move.from),
        ...inside.filter((each) => each.props.uid === defaultOwner && filed?.files.has(each.id)).map((each) => each.path),
      ];
      if (filed) held.push(...recorded.filter((path) => !reclaimed.has(path)));
    }
    // What is under a file given back was given back with it. The rest first, while the caller can enter each.
    await shareInsideAgain(
      cmd,
      moved.flatMap((move) => {
        const node = nodes.get(move.id)!;
        return reclaimed.has(move.from) && node.type === 'file' ? [] : [{
          path: move.from,
          node,
          access: { mode: move.mode, gid: move.gid, acl: move.acl },
          owner: areas.get(parseStagedPath(move.from)?.user ?? '')?.uid,
          resumed: asInAlbum.has(move),
        }];
      }),
      plan.inside ?? [],
      reclaimed,
    );
    const sharing = moved.filter((move) => !reclaimed.has(move.from));
    const reshared = await vfs.updateEach(
      cmd.access,
      sharing.map((move) => ({ ref: move.from, follow: false, props: { mode: modeOf(move), gid: move.gid, acl: move.acl ?? [] } })),
    );
    // Refused for one, among others, that archive up to 0.22.23 filed by a path through a staged link. A member is
    // told of their own alone: another's is not theirs to share.
    const told = new Set([...held, ...unowned]);
    const isTheirs = (move: typeof moved[number]) => nodes.get(move.id)!.props.uid === areas.get(parseStagedPath(move.from)?.user ?? '')?.uid;
    unshared.push(
      ...sharing.filter((move, i) => reshared[i].status === 'rejected' && !told.has(move.from) && (isAdmin(cmd.access) || isTheirs(move))).map((move) => move.from),
    );
  }
  for (const move of moved) now.set(move.id, move.from);

  const groups: string[] = [];
  if (plan.group) {
    const { group } = plan;
    const at = (await whereNow(vfs, cmd.access, [group.id])).get(group.id);
    if (at) {
      const album = await vfs.get(cmd.access, at);
      if (!verifyAccess(cmd.access, album.props, 'w')) throw new Error(`cannot write to ${at}`);
      // The album was given to the library's default owner when it was promoted, which its staging
      // owner may not take back alone, so the server gives it back to the caller: that, and only for
      // an album the default owner holds. The plan is a file in the caller's own home, so what it says
      // the group was is set with the caller's authority, never more.
      const reclaim = !isAdmin(cmd.access) && album.props.uid !== cmd.access.uid;
      if (reclaim && album.props.uid !== await defaultOwnerOf(vfs, cmd.access)) {
        throw new Error(`${at} is not the library's default owner's, to take back`);
      }
      await leaveLibrary(cmd, at);
      if (await vfs.exists(cmd.access, `${at}/files`) && (await vfs.childCount(cmd.access, `${at}/files`, { all: true })) === 0) {
        await vfs.unlink(cmd.access, `${at}/files`, at);
      }
      // Its profile is a library album's; as a group again it has none.
      if (await vfs.exists(cmd.access, `${at}/${PROFILE_NAME}`, { follow: false })) await vfs.unlink(cmd.access, `${at}/${PROFILE_NAME}`, at);
      await vfs.rename(cmd.access, dirname(at), basename(at), dirname(group.from), basename(group.from), { failIfExists: true });
      const links = group.links.filter((link) => now.get(link.id) === link.target);
      const cleared = Object.fromEntries(Object.keys(album.attrs).filter((key) => !(key in group.attrs)).map((key) => [key, null]));
      if (reclaim) await vfs.update({ ...cmd.access, admin: true }, group.from, { props: { uid: cmd.access.uid } });
      await vfs.update(cmd.access, group.from, {
        props: { ...group.props, acl: [] },
        attrs: { ...cleared, ...attrsFor(group.attrs, links.map((link) => link.id)) },
      });
      const names = await takenNames(vfs, cmd.access, group.from);
      const specs = links.map((link) => {
        const name = freeLinkName(link.name, names);
        names.add(name);
        return linkSpec(name, link.target, group.props);
      });
      // A cover of a photo hidden from the caller did not come along into the album.
      if (links.length > 0 && !names.has(COVER_LINK_NAME)) specs.push(linkSpec(COVER_LINK_NAME, links[0].target, group.props));
      if (specs.length > 0) await vfs.createTree(cmd.access, group.from, specs);
      groups.push(group.from);
    }
  }
  groups.push(...await restoreGroups(vfs, cmd.access, plan.groups, now));

  const albumPaths = await whereNow(vfs, cmd.access, albums);
  for (const id of created) {
    const path = albumPaths.get(id);
    if (path && id !== plan.group?.id && await deleteIfEmpty(cmd, path)) albumPaths.delete(id);
  }
  for (const [id, path] of albumPaths) if (id !== plan.group?.id) await cmd.execute(`album-span ${shq(path)}`);

  // The record of an album that stays is what the undo of the rest in it goes by.
  for (const id of made) if (held.length === 0 && (id === plan.group?.id || !albumPaths.has(id))) await forgetFiled(vfs, cmd.access, id);

  return { restored: moved.length, groups, stayed, unowned, held, unshared };
};

/**
 * Undo a discard: each of its trash batches still in the trash it went into (`plan.home`) is
 * restored whole, the files that came back have their duplicate findings decided again at once
 * (`recordPaths`), and the groups they left get them back, with `owner`'s authority: the staging area's
 * owner may write the plan. A batch no longer there — emptied, or restored from the Trash page — is reported.
 */
const undoTrashed = async (cmd: Command, plan: Extract<StagingUndoPlan, { kind: 'trashed' }>, batches: string[], owner: Access): Promise<OlderOutcome> => {
  const stayed: string[] = [];
  const back: string[] = [];
  for (const batch of batches) {
    const result = await cmd.execute(`HOME=${shq(plan.home)} JSON_OUTPUT=1 trash restore ${shq(batch)}`);
    if (result.code !== 0) {
      stayed.push(`trash batch ${batch}: ${result.stderr.trim().replace(/^trash: /, '') || 'not restored'}`);
      continue;
    }
    back.push(...(JSON.parse(result.stdout) as TrashRestoreResult).restored.map((entry) => entry.path));
  }
  if (back.length > 0) await recordPaths(cmd, back);
  const now = await whereNow(cmd.sys.vfs, cmd.access, plan.groups.flatMap((group) => group.links.map((link) => link.id)));
  const groups = await restoreGroups(cmd.sys.vfs, owner, plan.groups, now);
  return { restored: back.length, groups, stayed };
};

/** An entry whose plan is of a filing or a discard. */
type OlderEntry = { node: string; attrs: StagingJournalAttrs; body: string; plan: Extract<StagingUndoPlan, { kind: 'filed' | 'trashed' }> };

/** Whether `plan` is of a filing or a discard. */
export const isOlder = (plan: StagingUndoPlan | null): plan is OlderEntry['plan'] => plan?.kind === 'filed' || plan?.kind === 'trashed';

/**
 * How an entry was undone: with its `outcome`, what is to be `told` of files that are back but not as they were, and
 * `settle`, to run once it is marked undone. Or, with nothing changed, `refused`; or to be undone `asOwner`, with
 * the rights of who may write the entry, where `unproven` says of a failure why no others are used.
 */
type Older =
  | { outcome: UndoOutcome; told: { reason: string; files: string[] }[]; settle: () => Promise<void> }
  | { refused: { reason: string; files: string[] } }
  | { asOwner: true; unproven?: string };

/**
 * Undo `entry` of `user`'s by its plan. An administrator undoes someone else's (`owner`, who may have written it) with
 * that person's authority, but for a filing the server knows is as it was made (`filingOf`), which goes by what was recorded
 * then, and a discard into the administrator's own trash. A discard into anybody else's is refused: nothing shows that the
 * entry names the trash it went to. A filing that would move what `owner` may not move is refused with nothing changed.
 */
export const undoOlder = async (cmd: Command, user: string, owner: Access | undefined, entry: OlderEntry): Promise<Older> => {
  const { vfs } = cmd.sys;
  const { plan, attrs } = entry;
  if (plan.kind === 'trashed') {
    if (owner) {
      const home = resolve(plan.home);
      if (`${home}/`.startsWith(`${stagingRoots(user).homePath}/`)) return { asOwner: true };
      if (home !== resolve(cmd.env.HOME ?? '/')) {
        throw new Error(`it says its files went to the trash in ${plan.home}, which the server has no record of: whoever's trash that is can restore them there`);
      }
    }
    return { outcome: await undoTrashed(cmd, plan, attrs.batches ?? plan.batches, owner ?? cmd.access), told: [], settle: () => Promise.resolve() };
  }

  const recorded = owner && await filingOf(vfs, owner.uid, entry.node, entry.body);
  const { albums, created } = recorded ?? { albums: attrs.albums ?? [], created: attrs.created ?? [] };
  if (owner && !recorded) {
    const unproven = `the server has no record of what this entry was made as, so it is undone only as far as ${user} may. ` +
      `If its files are ${user}'s, move each back to where it was staged, run staging-owner-repair --user ${user}, then undo it again`;
    const closed = await closedToOwner(vfs, cmd.access, owner, plan, created, albums);
    return closed.length > 0 ? { refused: { reason: `${user} may not move these files: ${unproven}`, files: closed } } : { asOwner: true, unproven };
  }
  const { unowned = [], held = [], unshared = [], ...outcome } = await undoFiled(cmd, entry.node, plan, created, albums);
  const told = [
    { reason: `the files are back, but not ${user}'s yet: an administrator can look at them with staging-owner-repair --user ${user} --verbose`, files: unowned },
    { reason: "some files are back, but still the default owner's: they are in another folder too, or hidden or closed", files: held },
    { reason: 'the files are back, but their own sharing could not be set again: look at who can see them', files: unshared },
  ];
  return {
    outcome,
    told: told.filter((each) => each.files.length > 0),
    settle: async () => {
      if (held.length === 0) await forgetFiled(vfs, cmd.access, entry.node);
    },
  };
};
