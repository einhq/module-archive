/**
 * Undoing a replacement (`@archive/staging/replace`): the library photo comes out of the trash and has its
 * place in the album again, and the file that took it goes back to where it was staged.
 *
 * Which two they are, and what groups the file was in, the server wrote down (`leftGroupsOf`); what the
 * decision did to them is in the audit trail (`readDecision`). No member can write either.
 *
 * - Refused, with nothing changed, while they cannot change places: the file is not in that folder any
 *   more, the photo not in the trash, or something is where the file was staged. The entry can be undone later.
 * - What was made of the file in the library is the photo's: who may see it, its stacks, the albums it was
 *   linked in, the comments made on it and the share links that open it.
 * - What was changed on the file itself since stays with it, and is reported.
 * - An undo cut off anywhere is finished by running it again, and so is a replacement that was: each step
 *   goes by where things are now.
 */
import type { AuditRecord } from '@ein/api';
import { type Command, isHiddenMode, isLinkUid, matchLinkAccess, type Node, shq } from '@ein/client';
import { basename, dirname } from '@std/path';
import { decodeTime, monotonicUlid } from '@std/ulid';
import { takeName } from '@archive/media/free-name';
import { COMMENTS_DIR } from '@archive/media/merge-duplicates';
import { albumsShowing, announceMembers, leadPortraits, moveShareLinks, moveTo, restack, shareLinksTo, takeOver } from '@archive/media/take-over';
import { takenNames } from '@archive/sources';
import { recordPaths } from '@archive/staging/duplicates';
import { leftGroupsOf, type Replaced } from '@archive/staging/left-groups';
import { withCategoryLocks } from '@archive/staging/lock';
import { idsAt } from '@archive/staging/nodes-at';
import { defaultOwnerOf, PINNED_ATTR } from '@archive/staging/ownership';
import { groupsDirOf } from '@archive/staging/paths';
import { type Decision, type Due, putBack, readDecision, READER, same, type Trail } from '@archive/staging/trail';
import { isWhereItSays, leaveOtherGroups, restoreLeft, type Undoing } from '@archive/staging/trail-undo';
import { assertRestorable, correctEntries, restore, tidyTrash, type Trashed, trashedBy } from '@archive/staging/trail-undo-discard';
import { putBackUnder, valuesBefore } from '@archive/staging/trail-values';
import type { UndoOutcome } from '@archive/staging/undo';

const isUnder = (path: unknown, folder: string): path is string => typeof path === 'string' && path.startsWith(`${folder}/`);
const isAtOrUnder = (path: unknown, folder: string): path is string => path === folder || isUnder(path, folder);

/** The paths of `ids` that are under `folder`, by id. */
const pathsUnder = async ({ cmd }: Undoing, ids: string[], folder: string): Promise<Map<string, string>> => {
  const paths = ids.length > 0 ? await cmd.sys.vfs.resolveIdPaths(READER, ids) : new Map<string, string[]>();
  return new Map([...paths].flatMap(([id, all]) => {
    const path = all.find((each) => isUnder(each, folder));
    return path === undefined ? [] : [[id, path] as const];
  }));
};

/**
 * Where a replacement's two are: the folder in the library, the path there of the photo and of the file while they are in it, and the
 * photo in the trash (`due`) while it is not. The file is in the folder or staged again.
 */
type Places = { folder: string; photoAt?: string; fileAt?: string; due: Trashed[] };

/** Find the two of a replacement in the folder `folderId`, refusing what keeps them from changing places. */
const findPlaces = async ({ cmd, decision }: Undoing, folderId: string, { photo, file }: Replaced): Promise<Places> => {
  const { vfs } = cmd.sys;
  const [name, photoName] = [basename(file.path), basename(photo.path)];
  const paths = await vfs.resolveIdPaths(READER, [folderId, photo.id, file.id]);
  const folder = paths.get(folderId)?.[0];
  if (folder === undefined) throw new Error(`${dirname(photo.path)}, where ${photoName} was, is not there any more`);
  const inFolder = (id: string) => paths.get(id)?.find((path) => dirname(path) === folder);
  const [photoAt, fileAt] = [inFolder(photo.id), inFolder(file.id)];
  if (fileAt === undefined && !paths.get(file.id)?.includes(file.path)) {
    const now = paths.get(file.id)?.[0];
    const isShown = now !== undefined && await vfs.get(cmd.access, now).then(() => true, () => false);
    throw new Error(`${name} is not in ${folder} any more${isShown ? `, but at ${now}` : ''}: put it back there first`);
  }
  if (fileAt !== undefined) {
    if (!(await isWhereItSays(vfs, dirname(file.path)))) {
      throw new Error(`${dirname(file.path)}, which ${name} came from, is not there any more: make that folder again first`);
    }
    if (await vfs.exists(READER, file.path, { follow: false })) throw new Error(`something else is at ${file.path} now, which ${name} came from: move that first`);
  }
  if (photoAt !== undefined) return { folder, photoAt, fileAt, due: [] };
  const trashed = trashedBy(decision, (from) => from === photo.path);
  const inTrash = await idsAt(vfs, READER, trashed.map((each) => each.to));
  const due = trashed.filter((each) => each.id === photo.id && inTrash.get(each.to) === photo.id);
  if (due.length === 0) throw new Error(`${photoName} is not in the trash any more, so it cannot have its place back`);
  await assertRestorable(cmd, decision.made, due);
  return { folder, fileAt, due };
};

/** Share the photo as the file is that has its place, when somebody has shared that otherwise since. A share link's own right follows the link. */
const shareAlike = async ({ cmd, changed }: Undoing, fileAt: string, photoAt: string): Promise<void> => {
  const { vfs } = cmd.sys;
  const [file, photo] = [await vfs.get<Record<string, unknown>>(READER, fileAt), await vfs.get<Record<string, unknown>>(READER, photoAt)];
  const own = (
    node: Node<Record<string, unknown>>,
  ) => [node.props.mode, node.props.gid, (node.props.acl ?? []).filter((entry) => !isLinkUid(entry.uid)), node.attrs[PINNED_ATTR] === true];
  if (same('', own(file), own(photo))) return;
  const [isHidden, isPinned] = [isHiddenMode(file.props.mode), file.attrs[PINNED_ATTR] === true];
  const more = [
    ...(isHidden === isHiddenMode(photo.props.mode) ? [] : [isHidden ? '--hide' : '--unhide']),
    ...(isPinned === (photo.attrs[PINNED_ATTR] === true) ? [] : [isPinned ? '--pin' : '--unpin']),
  ];
  const shared = await cmd.execute(['access-set -L --strict --reference', shq(fileAt), ...more, shq(photoAt)].join(' '));
  if (shared.code !== 0) changed.add(`${photoAt} (sharing)`);
};

/** What the decision moved from under the photo to under the file: the nodes, each with its path under the photo. */
const takenFrom = ({ trails }: Decision, { photo, file }: Replaced): Map<string, string> =>
  new Map([...trails.values()].flatMap(({ id, done }) => {
    const taken = done.find((record) => record.op === 'move' && isUnder(record.fromPath, photo.path) && isUnder(record.path, file.path));
    return taken ? [[id, taken.fromPath!.slice(photo.path.length + 1)] as const] : [];
  }));

/**
 * Give the photo, at `photoAt` again, what is its own under the file, which is staged again: what the decision moved there, as it was, and the
 * comments made since. What somebody changed on it since stays so.
 */
const giveBack = async (undoing: Undoing, replaced: Replaced, photoAt: string): Promise<void> => {
  const { cmd: { sys: { vfs } }, writer, decision } = undoing;
  const { path } = replaced.file;
  const taken = takenFrom(decision, replaced);
  const there = await pathsUnder(undoing, [...taken.keys()], path);
  const moves = [...there].map(([id, from]) => ({ from, to: `${photoAt}/${taken.get(id)!}` }));

  const comments = `${path}/${COMMENTS_DIR}`;
  const since = (await vfs.exists(READER, comments) ? await vfs.children(READER, comments, { all: true }) : [])
    .filter(({ node }) => !taken.has(node.id) && decodeTime(node.id) >= decision.made.timestamp);
  if (since.length > 0) {
    await vfs.ensure(writer, 'directory', photoAt, COMMENTS_DIR);
    const used = new Set([...await takenNames(vfs, READER, `${photoAt}/${COMMENTS_DIR}`), ...taken.values().map((name) => basename(name))]);
    moves.push(...since.map(({ name }) => ({ from: `${comments}/${name}`, to: `${photoAt}/${COMMENTS_DIR}/${takeName(name, used)}` })));
  }
  const refused = moves.length > 0 ? (await vfs.renameMany(writer, moves, { failIfExists: true })).find((outcome) => outcome.status === 'rejected') : undefined;
  if (refused) throw refused.reason;

  const back = await pathsUnder(undoing, [...taken.keys()], photoAt);
  const nodes = await vfs.getNodesByIds(READER, [...back.keys()]);
  const due = [...back].flatMap(([id, at]): Due[] => {
    const { changes } = valuesBefore(nodes.get(id)!, decision.trails.get(id)!, (part, key) => part === 'props' && key === 'tier');
    return changes.length > 0 ? [{ id, path: at, changes }] : [];
  });
  await putBack(vfs, writer, due);
};

/**
 * Take away what the decision made under the file, which is staged again, and the links it made anywhere but in the suggested groups. A folder
 * it made stays while anything else is in it.
 */
const removeMade = async (undoing: Undoing, { file }: Replaced): Promise<void> => {
  const { cmd: { sys: { vfs } }, writer, decision } = undoing;
  const all = [...decision.trails.values()].filter(({ done }) => done[0]?.op === 'create');
  const made = all.filter(({ done }) => isUnder(done[0].path, file.path));
  const paths = await pathsUnder(undoing, made.map((trail) => trail.id), file.path);
  const at = (isFolder: boolean) => made.flatMap(({ id, type }) => (type === 'directory') === isFolder ? paths.get(id) ?? [] : []);
  const nodes = at(false);
  const links = all.filter((trail) => isLinkElsewhere(trail, file)).map((trail) => trail.id);
  const there = links.length > 0 ? await vfs.resolveIdPaths(READER, links) : new Map<string, string[]>();
  await vfs.unlinkMany(writer, [...nodes.filter((path) => !nodes.some((other) => isUnder(path, other))), ...[...there.values()].flat()], { recursive: true });
  // The innermost first, which the others are empty without.
  for (const path of at(true).sort((a, b) => b.length - a.length)) await vfs.unlink(writer, path, dirname(path)).catch(() => undefined);
};

/** Whether `trail` tells of a link the decision made, changed or took away that is neither under the file nor in a suggested group, which are given back by themselves. */
const isLinkElsewhere = ({ type, done }: Trail, file: Replaced['file']): boolean => {
  if (type !== 'softlink' || done.length === 0) return false;
  const groupsDir = groupsDirOf(file.path);
  return !isUnder(done[0].path, file.path) && (groupsDir === undefined || !isUnder(done[0].path, groupsDir));
};

/**
 * Give back the links the decision led elsewhere or took away, but for those of the suggested groups: each leads where it did, and what led to the
 * photo, or to something under it, to that where it is now. One that somebody has led elsewhere since, or whose name is taken, stays so.
 */
const linksBack = async (undoing: Undoing, { photo, file }: Replaced, photoAt: string): Promise<void> => {
  const { cmd: { sys: { vfs } }, writer, decision } = undoing;
  const [led, gone] = [new Map<string, string>(), new Map<string, { softlink: string; uid: number; gid: number }>()];
  for (const trail of decision.trails.values()) {
    if (!isLinkElsewhere(trail, file) || trail.done[0].op === 'create') continue;
    // A link that is taken away has its owner and target in the trail, and those before the first change to them are what it had.
    const [target, uid, gid] = ['softlink', 'uid', 'gid'].map((key) => trail.done.find((record) => record.props?.[key])?.props?.[key].from);
    if (typeof target !== 'string') continue;
    const softlink = isAtOrUnder(target, photo.path) ? `${photoAt}${target.slice(photo.path.length)}` : target;
    const { op, path } = trail.done[trail.done.length - 1];
    if (op === 'delete') gone.set(path, { softlink, uid: uid as number, gid: gid as number });
    else led.set(trail.id, softlink);
  }

  const [nodes, paths] = led.size > 0 ? await Promise.all([vfs.getNodesByIds(READER, [...led.keys()]), vfs.resolveIdPaths(READER, [...led.keys()])]) : [new Map(), new Map()];
  await vfs.updateEach(
    writer,
    [...led].flatMap(([id, softlink]) => {
      const ref = paths.get(id)?.[0];
      if (ref === undefined || nodes.get(id)?.props.softlink === softlink) return [];
      return [{
        ref,
        follow: false,
        props: { softlink },
        guard: (node: Node) => {
          if (node.id !== id || !isAtOrUnder(node.props.softlink, photoAt)) throw new Error('leads elsewhere since');
        },
      }];
    }),
  );
  for (const [path, props] of gone) {
    if (await vfs.exists(READER, path, { follow: false }) || !(await isWhereItSays(vfs, dirname(path)))) continue;
    await vfs.create(writer, 'softlink', dirname(path), basename(path), { props: { ...props, mode: 0o777 } });
  }
  // A link to something hidden is listed only to whoever may read that.
  await matchLinkAccess(vfs, [...led.values(), ...[...gone.values()].map((link) => link.softlink)]);
};

/**
 * Undo the replacement by `user` whose journal entry the record `made` says was made:
 *
 * 1. the photo is restored to its folder, beside the file, shared as that is now, and in its stacks;
 * 2. the file moves back to staging, and what leads to it in the library leads to the photo;
 * 3. what the decision took from under the photo goes back there, with the comments made since, and what it made under the file goes;
 * 4. every other link the decision led elsewhere or took away is as it was: stars, a label's, portraits;
 * 5. the portraits chosen since and the share links follow the photo, and the file's other values, owner and sharing go back to what they were (`putBackUnder`);
 * 6. the suggested groups the file was in get it back (`restoreLeft`), holding the category's lock, and both have their duplicate findings decided again.
 *
 * The two are together in the album for a moment, so it is never without either.
 */
export const undoReplace = async (cmd: Command, _user: string, made: AuditRecord): Promise<UndoOutcome> => {
  const { vfs } = cmd.sys;
  const deciding = cmd.forDecision(monotonicUlid(), made.id);
  const { access } = deciding;
  // The server puts back what the trail says was there: links and comments are others' too.
  const undoing: Undoing = {
    cmd: deciding,
    writer: { ...access, admin: true, seesHidden: true },
    decision: await readDecision(vfs, made, cmd.access),
    outcome: { restored: 0, groups: [], stayed: [] },
    changed: new Set(),
  };
  const { writer, outcome, changed } = undoing;
  const left = await leftGroupsOf(vfs, made.nodeId);
  const { replaced, into } = left ?? {};
  if (!replaced || into === undefined) {
    if (undoing.decision.trails.size > 0) throw new Error('what it replaced was not written down');
    return outcome;
  }
  const { photo, file } = replaced;

  const { folder, fileAt, due, ...places } = await findPlaces(undoing, into, replaced);
  let { photoAt } = places;
  if (photoAt === undefined) {
    await correctEntries(deciding, due);
    const errors = await restore(deciding, due);
    photoAt = (await vfs.resolveIdPaths(READER, [photo.id])).get(photo.id)?.find((path) => dirname(path) === folder);
    if (photoAt === undefined) throw new Error(`${basename(photo.path)} could not be restored: ${[...errors.values()][0] ?? 'it is still in the trash'}`);
  }
  if (fileAt !== undefined) {
    await shareAlike(undoing, fileAt, photoAt);
    // A replacement that was cut off may have left the links to the photo as they were.
    await restack(vfs, writer, await albumsShowing(vfs, [fileAt, photoAt]), file.id, photo.id);
    // What leads to it stays as it is, and is the photo's.
    await moveTo(vfs, access, file.id, fileAt, file.path, { relink: false });
  }
  const from = fileAt ?? undoing.decision.trails.get(file.id)?.undone.findLast((record) => record.op === 'move' && record.path === file.path)?.fromPath;
  if (from !== undefined) {
    const names = await takenNames(vfs, READER, folder);
    names.delete(basename(photoAt));
    const name = `${folder}/${takeName(basename(photo.path), names)}`;
    await takeOver(vfs, access, photo.id, photoAt, `${folder}/${basename(from)}`, name);
    photoAt = name;
  }

  undoing.decision = await readDecision(vfs, made, cmd.access);
  await giveBack(undoing, replaced, photoAt);
  await removeMade(undoing, replaced);
  await linksBack(undoing, replaced, photoAt);
  await leadPortraits(vfs, writer, photoAt);
  const opened = (await shareLinksTo(vfs, file.id)).filter((link) => replaced.links.includes(link.id) || link.createdAt >= made.timestamp);
  for (const { id } of await moveShareLinks(deciding, opened.map((link) => link.id), photoAt)) changed.add(`${file.path} (share link ${id})`);

  const soFar = await readDecision(vfs, made, cmd.access);
  const kept = await putBackUnder(vfs, access, writer, soFar, [{ id: file.id, path: file.path }], [into], await defaultOwnerOf(vfs, access), { isReplaced: true });
  for (const path of kept) changed.add(path);

  const { groups } = left!;
  await withCategoryLocks(groups.map((group) => dirname(group.path)), async () => {
    undoing.decision = await readDecision(vfs, made, cmd.access);
    await restoreLeft(undoing, groups, undefined, await leaveOtherGroups(undoing, groups, []));
    await matchLinkAccess(vfs, [file.path, photoAt, ...groups.flatMap((group) => group.links.map((link) => link.target))]);
  });
  await announceMembers(vfs, (await albumsShowing(vfs, [photoAt])).filter((album) => album.isLinked));
  await recordPaths(deciding, [file.path, photoAt]);
  await tidyTrash(deciding, undoing.decision);
  outcome.restored = 1;
  return { ...outcome, changed: [...changed].sort() };
};
