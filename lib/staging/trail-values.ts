/**
 * Giving the files an undo brought back to staging what they had before they were filed, them and all they
 * hold: owner, sharing and every other value, by the audit trail (`undoByTrail`).
 *
 * The library shares what is in an album as the album is, when it is filed and every time the album is
 * shared otherwise. So what a node has now is the album's when the last change of its sharing was the
 * filing's, or was made by whoever gave the album's folder that same sharing since: that goes back. Any other
 * change since is somebody's choice: it stays, and is reported. Who may do what with a node is one
 * choice, that goes back whole or not at all.
 *
 * What was made under a file since it was filed, as a face found in it, goes to whom the file goes to, but for
 * what somebody closed or pinned, and what may be there from elsewhere: the server writes, so a name given to a
 * folder of someone else's must not make what they put in it the caller's.
 */
import { type Command, isAdmin, isHiddenMode, MODE_HIDDEN, type Node, verifyAccess } from '@ein/client';
import type { AuditRecord } from '@ein/api';
import { HOLD_ATTR } from '@media/file-rules';
import { dirname, join } from '@std/path';
import { decodeTime } from '@std/ulid';
import { DUPLICATE_ATTR } from '@archive/staging/duplicates';
import { MATCHES_ATTR } from '@archive/staging/match';
import { modeUnder, PINNED_ATTR } from '@archive/staging/ownership';
import { type Change, changesIn, type Decision, type Due, isOfDecision, isTooLarge, type Part, putBack, READER, same, type Trail, trailsOf } from '@archive/staging/trail';

type Vfs = Command['sys']['vfs'];
type Access = Command['access'];

/** Nodes read by path at a time. */
const LISTED_AT_ONCE = 500;

/** The bits of a mode that say what its group and everyone else may do. */
const SHARED_BITS = 0o077;

/** Who may do what with a node, and whose it is. */
const SHARING = ['mode', 'gid', 'acl'] as const;
type State = Pick<Node['props'], (typeof SHARING)[number] | 'uid'>;

/** What the library works out for itself, or which store holds a node: no choice of anybody's, so nobody is told that it stays. */
const NOT_TOLD = new Set<string>([MATCHES_ATTR, DUPLICATE_ATTR, HOLD_ATTR]);
const NOT_DECIDED = new Set<string>([...SHARING, 'uid', 'tier']);

const stateOf = ({ mode, gid, acl, uid }: Node['props']): State => ({ mode, gid, acl, uid });

/** What a node with `state` had before the write `record`. */
const before = (state: State, record: AuditRecord): State => {
  const was = { ...state } as Record<string, unknown>;
  for (const key of [...SHARING, 'uid']) if (record.props?.[key]) was[key] = record.props[key].from;
  return was as State;
};

const changesSharing = (record: AuditRecord): boolean => record.op === 'update' && SHARING.some((key) => record.props?.[key] !== undefined);
const changesOwner = (record: AuditRecord): boolean => record.op === 'update' && record.props?.uid !== undefined;

/** A change of who may do what with a node or whose it is, and what the node had after it. */
type Given = { record: AuditRecord; state: State };

/** Every such change among `records`, oldest first, of a node that has `now` after them. */
const givenBy = (now: State, records: AuditRecord[]): Given[] => {
  const given: Given[] = [];
  let state = now;
  for (const record of records.toReversed()) {
    if (changesSharing(record) || changesOwner(record)) given.push({ record, state });
    state = before(state, record);
  }
  return given.reverse();
};

/** What a node that has `now` after `records` had when the record or node `id` was made. */
const stateAt = (now: State, records: AuditRecord[], id: string): State => records.filter((record) => record.id > id).reduceRight(before, now);

/** The folders a filing shared its files as: how they were shared at any time since, what anybody but the filing gave them, and whether that was anything. */
type Containers = { shared: Set<string>; given: Given[]; isChanged: boolean };

/** What a group and everyone may do with a node of `state`, as a key. */
const sharedKey = ({ mode, gid, acl }: State): string => JSON.stringify([mode & SHARED_BITS, gid, acl ?? []]);

/** Whether the same people may read and write nodes of `a` and `b`, a folder being entered by who may read it. */
const isReadAlike = (a: State, b: State): boolean => sharedKey({ ...a, mode: a.mode & 0o066 }) === sharedKey({ ...b, mode: b.mode & 0o066 });

/** Whether nobody but its owner may do anything with a node of `state`. */
const isClosed = ({ mode, acl }: State): boolean => (mode & SHARED_BITS) === 0 && !acl?.length;

const readContainers = async (vfs: Vfs, ids: string[], isOurs: (record: AuditRecord) => boolean, since: string): Promise<Containers> => {
  const found: Containers = { shared: new Set(), given: [], isChanged: false };
  const [nodes, trails] = await Promise.all([vfs.getNodesByIds(READER, ids), trailsOf(vfs, ids, since)]);
  for (const id of ids) {
    const props = nodes.get(id)?.props;
    const records = trails.get(id) ?? [];
    // What one that is gone had is in the record of its deletion.
    const now = props ? stateOf(props) : {} as State;
    const given = givenBy(now, records);
    for (const state of [now, records.reduceRight(before, now), ...given.map((each) => each.state)]) if (state.mode !== undefined) found.shared.add(sharedKey(state));
    found.given.push(...given.filter(({ record }) => !isOurs(record)));
  }
  found.isChanged = found.given.length > 0;
  return found;
};

/** A node an undo brought back, or something one holds: what it lies in, and the nearest file above it. */
type Found = { node: Node; path: string; depth: number; parent?: Found; file?: Found };

/** The nodes at `roots`, and all they hold, whatever is above another first. Links are not followed. */
const walk = async (vfs: Vfs, roots: { id: string; path: string }[]): Promise<Found[]> => {
  const nodes = await vfs.getNodesByIds(READER, roots.map((root) => root.id));
  const seen = new Set(nodes.keys());
  const found: Found[] = roots.flatMap(({ id, path }) => nodes.has(id) ? [{ node: nodes.get(id)!, path, depth: 0 }] : []);
  let level = found.filter(({ node }) => node.props.softlink === undefined);
  while (level.length > 0) {
    const below: Found[] = [];
    for (let start = 0; start < level.length; start += LISTED_AT_ONCE) {
      const some = level.slice(start, start + LISTED_AT_ONCE);
      const listings = await vfs.childrenMany(READER, some.map((each) => each.path), { all: true, follow: false });
      listings.forEach((listing, i) => {
        if (listing.status === 'rejected') return;
        const parent = some[i];
        for (const { name, node } of listing.value) {
          // A node can hang in several folders, itself included.
          if (seen.has(node.id)) continue;
          seen.add(node.id);
          below.push({ node, path: join(parent.path, name), depth: parent.depth + 1, parent, file: parent.node.type === 'directory' ? parent.file : parent });
        }
      });
    }
    found.push(...below);
    level = below.filter(({ node }) => node.props.softlink === undefined);
  }
  return found;
};

/** Whether who made the change `given` gave a node of `others` the same sharing: it is that node's, shared with all in it. */
const isGivenToo = ({ record, state }: Given, others: Given[]): boolean => {
  const isHidden = isHiddenMode(state.mode);
  const isHiding = isHidden !== isHiddenMode(before(state, record).mode);
  return others.some((each) =>
    each.record.uid === record.uid && changesSharing(each.record) && sharedKey(each.state) === sharedKey(state) && (!isHiding || isHiddenMode(each.state.mode) === isHidden)
  );
};

/** What a node gets back: what it is to have, and what of its sharing (`sharing`) and owner (`owner`) is somebody's choice since. */
type Judged = { target: State; keeps: { sharing: boolean; owner: boolean } };

/** Which records are the decision's (`done`), which its undos' (`undone`), and which the library's own, whoever made them (`library`). */
type Whose = Record<'done' | 'undone' | 'library', (record: AuditRecord) => boolean>;

/**
 * What the node `now` is to have, by its `records` since the filing: what it had before the first change that was
 * the filing's or the album's, unless the last was somebody's own. What an undo cut off did is no change of anybody's.
 */
const judge = (now: State, records: AuditRecord[], album: Given[], is: Whose, isKept: boolean): Judged => {
  const after = new Map(givenBy(now, records).map(({ record, state }) => [record, state]));
  /** What `keys` were before all of `changes` that `isTheirs`, or are after the last of them when that is not, and an undo changed them since. */
  const settle = (changes: AuditRecord[], isTheirs: (record: AuditRecord) => boolean, isKept: boolean): { state: State; keeps: boolean } => {
    const others = changes.filter((record) => !is.undone(record));
    const last = others.at(-1);
    if (last === undefined) return { state: changes.length > 0 ? before(after.get(changes[0])!, changes[0]) : now, keeps: isKept };
    if (isKept || !isTheirs(last)) return { state: after.get(last)!, keeps: true };
    const first = others.find(isTheirs)!;
    return { state: before(after.get(first)!, first), keeps: false };
  };
  const isOurs = (record: AuditRecord) => is.done(record) || is.library(record);
  const sharing = settle(records.filter(changesSharing), (record) => isOurs(record) || isGivenToo({ record, state: after.get(record)! }, album), isKept);
  const owner = settle(
    records.filter(changesOwner),
    (record) => isOurs(record) || album.some((each) => each.record.uid === record.uid && each.state.uid === record.props!.uid.to),
    false,
  );
  return {
    target: { mode: sharing.state.mode, gid: sharing.state.gid, acl: sharing.state.acl, uid: owner.state.uid },
    keeps: { sharing: sharing.keeps, owner: owner.keeps },
  };
};

/** Whether `records` lead one to the next and end at what `node` has now: nobody else changed its sharing or owner. */
const isAllOf = (node: Node, records: AuditRecord[]): boolean =>
  changesIn(records).every(({ part, key, changes }) =>
    part !== 'props' || !(key === 'uid' || SHARING.some((each) => each === key)) ||
    (changes.every((change, i) => i === 0 || same(key, change.from, changes[i - 1].to)) && same(key, changes.at(-1)!.to, (node.props as Record<string, unknown>)[key]))
  );

/** The values other than sharing and owner that `trail` says were set on `node`, each as it was before; and those changed since, by name. */
export const valuesBefore = (
  node: Node,
  trail: Trail,
  isLeftOut = (part: Part, key: string): boolean => part === 'props' && NOT_DECIDED.has(key),
): { changes: Change[]; kept: string[] } => {
  const changes: Change[] = [];
  const kept: string[] = [];
  for (const { part, key, changes: made } of changesIn([...trail.done, ...trail.undone])) {
    if (isLeftOut(part, key)) continue;
    const last = made[made.length - 1].to;
    // A change that does not start where the one before it ended follows somebody's own, which is what goes back then.
    const own = Math.max(made.findLastIndex((change, i) => i > 0 && !same(key, change.from, made[i - 1].to)), 0);
    const value = made[own].from;
    const now = (node[part] as Record<string, unknown>)[key];
    const isLost = isTooLarge(value) || isTooLarge(last);
    if (same(key, now, value) && !isLost) continue;
    if (isLost || !same(key, now, last)) kept.push(key);
    else changes.push({ part, key, expected: last, value });
  }
  return { changes, kept: kept.filter((key) => !NOT_TOLD.has(key)) };
};

/** The changes that give `node` what `target` says. */
const changesTo = (node: Node, target: Partial<State>): Change[] =>
  Object.entries(target).flatMap(([key, value]) => {
    const now = (node.props as Record<string, unknown>)[key];
    return same(key, now, value) ? [] : [{ part: 'props' as Part, key, expected: now, value }];
  });

/**
 * Give what is at `roots`, back in staging, and all it holds what `decision` changed on it, and what the album it
 * was in did (`containers`, ids of the folders filed into), as `writer`, the server when that is what puts it back for `caller`. Answers what
 * stays as it is since somebody changed it, each path with what of it.
 *
 * With `isReplaced`, another file has their place in the library again, and with it whatever anybody shared them as there: nothing of that stays.
 */
export const putBackUnder = async (
  vfs: Vfs,
  caller: Access,
  writer: Access,
  decision: Decision,
  roots: { id: string; path: string }[],
  containers: string[],
  defaultOwner: number,
  { isReplaced = false }: { isReplaced?: boolean } = {},
): Promise<string[]> => {
  const { made, trails } = decision;
  const is: Whose = {
    done: (record) => isOfDecision(made, record),
    undone: (record) => record.cause === made.id && record.decision !== undefined,
    library: () => isReplaced,
  };
  const album = await readContainers(vfs, containers, (record) => is.done(record) || is.undone(record), made.id);
  const found = await walk(vfs, roots);
  const names = await vfs.getParentLinksByIds(READER, found.map(({ node }) => node.id));
  const recordsOf = (id: string): AuditRecord[] => [...trails.get(id)?.done ?? [], ...trails.get(id)?.undone ?? []];
  const isMadeSince = ({ node }: Found): boolean => decodeTime(node.id) >= made.timestamp && !trails.get(node.id)?.done.length;

  // The whole trail of those the decision's own records do not say all of.
  const asked = new Set<string>();
  for (const each of found) {
    const { node } = each;
    const isTold = !album.isChanged && node.attrs[PINNED_ATTR] !== true && (names.get(node.id)?.length ?? 0) <= 1 && isAllOf(node, recordsOf(node.id));
    if (!isTold) asked.add(node.id);
    if (isMadeSince(each)) { for (let at: Found | undefined = each; at; at = at.parent) asked.add(at.node.id); }
  }
  const whole = await trailsOf(vfs, [...asked], made.id);
  const trailOf = (id: string): AuditRecord[] => asked.has(id) ? whole.get(id) ?? [] : recordsOf(id);
  /**
   * Whether what is in `each` may be there from elsewhere: it has another name, or was given one or moved since the filing. The filing and its
   * undos moved what is at `roots` alone: a move below by them is of a command the caller put in the way of theirs.
   * One somebody put straight back where an undo had just taken it from has been nowhere else.
   */
  const isBroughtIn = ({ node, parent }: Found): boolean => {
    if ((names.get(node.id)?.length ?? 0) > 1) return true;
    const records = trailOf(node.id);
    const steps = records.filter((record) => record.op === 'move' || (!is.undone(record) && (changesSharing(record) || changesOwner(record))));
    const isPutBack = (record: AuditRecord) => {
      const last = steps[steps.indexOf(record) - 1];
      return last?.op === 'move' && is.undone(last) && dirname(record.fromPath ?? '') === dirname(last.path) && dirname(record.path) === dirname(last.fromPath ?? '');
    };
    return records.some((record) =>
      record.op === 'link' || record.op === 'unlink' ||
      (record.op === 'move' && dirname(record.fromPath ?? '') !== dirname(record.path) &&
        (parent !== undefined || !(is.done(record) || is.undone(record) || isPutBack(record))))
    );
  };
  /** Those of `found` of which that is so, or of what they lie in. */
  const elsewhere = new Set<Found>();
  for (const each of found) if ((each.parent && elsewhere.has(each.parent)) || isBroughtIn(each)) elsewhere.add(each);

  /** Whether `each`, made under `file` since that was filed, goes where the file does: it was made there, for its owner or the library's, the caller may read it, and nobody has closed it. */
  const isTheFiles = (each: Found, file: Found): boolean => {
    const { node } = each;
    const { uid } = node.props;
    if (elsewhere.has(each) || (each.parent && apart.has(each.parent)) || (uid !== targets.get(file)!.state.uid && uid !== file.node.props.uid && uid !== defaultOwner)) {
      return false;
    }
    if (node.props.softlink !== undefined) return true;
    if (!isAdmin(caller) && (!verifyAccess(caller, node.props, 'r') || (isHiddenMode(node.props.mode) && caller.seesHidden !== true))) return false;
    const [now, records] = [stateOf(node.props), trailOf(node.id)];
    const [filesNow, filesRecords] = [stateOf(file.node.props), trailOf(file.node.id)];
    if (isClosed(stateAt(now, records, node.id)) && !isClosed(stateAt(filesNow, filesRecords, node.id))) return false;
    const last = givenBy(now, records).findLast(({ record }) => changesSharing(record) && !is.undone(record));
    return last === undefined || is.done(last.record) || isGivenToo(last, givenBy(filesNow, filesRecords)) ||
      isReadAlike(last.state, stateAt(filesNow, filesRecords, last.record.id));
  };

  /** What was made under a file since and stays as it is, and so all in it. */
  const apart = new Set<Found>();
  const targets = new Map<Found, { state: State; stays: boolean; isTold: boolean }>();
  const due = new Map<number, Due[]>();
  const kept: string[] = [];
  for (const each of found) {
    const { node, path, parent, file } = each;
    const now = stateOf(node.props);
    const records = trailOf(node.id);
    const isPinnedSince = records.some((record) => !is.done(record) && !is.undone(record) && record.attrs?.[PINNED_ATTR]?.to === true);
    const isLinkedSince = records.some((record) => record.op === 'link');
    const albums = elsewhere.has(each) ? [] : album.given;
    const judged = judge(now, records, albums, is, !isReplaced && (isPinnedSince || isLinkedSince));
    const above = parent && targets.get(parent)!;
    const isLink = node.props.softlink !== undefined;
    let target = judged.target;
    let isTold = above?.isTold === true;
    let stays = judged.keeps.sharing;

    if (isLink) {
      // A link's sharing follows what it leads to (`matchLinkAccess`), and is nobody's choice.
      isTold = true;
      if (file && isMadeSince(each) && !targets.get(file)!.stays && isTheFiles(each, file)) {
        const holder = targets.get(file)!.state;
        target = { ...now, uid: holder.uid, gid: holder.gid };
      }
    } else if (file && targets.get(file)!.stays) {
      // What is under a file is shared as it is.
      stays = true;
      isTold = true;
      const others = judge(now, records, albums, is, true);
      target = { ...others.target, uid: target.uid };
    } else if (parent && isMadeSince(each)) {
      const holder = targets.get(file ?? parent)!.state;
      const isPinned = node.attrs[PINNED_ATTR] === true;
      target = now;
      if (file) {
        if (isPinned || !isTheFiles(each, file)) apart.add(each);
        else {
          target = { uid: holder.uid, gid: holder.gid, mode: (modeUnder(node, holder.mode) & ~MODE_HIDDEN) | (holder.mode & MODE_HIDDEN), acl: holder.acl };
        }
      } else if (!stays && !isPinned && !elsewhere.has(each) && album.shared.has(sharedKey(now))) {
        target = { uid: now.uid, gid: holder.gid, mode: (now.mode & modeUnder(node, holder.mode) & ~MODE_HIDDEN) | (holder.mode & MODE_HIDDEN), acl: [] };
      }
      // Nobody filed it, so there is nothing to tell of what it keeps.
      isTold = true;
    }

    if (!isTold) {
      if (judged.keeps.sharing && records.some(changesSharing)) kept.push(`${path} (sharing)`);
      if (judged.keeps.owner) kept.push(`${path} (owner)`);
    }
    targets.set(each, { state: target, stays, isTold: isTold || judged.keeps.sharing });

    const trail = trails.get(node.id);
    const values = trail ? valuesBefore(node, trail) : { changes: [], kept: [] };
    kept.push(...values.kept.map((key) => `${path} (${key})`));
    const changes = [...values.changes, ...changesTo(node, target)];
    if (changes.length > 0) {
      if (!due.has(each.depth)) due.set(each.depth, []);
      due.get(each.depth)!.push({ id: node.id, path, changes });
    }
  }
  // The deepest first: what holds them may be closed to the writer once it is as it was.
  for (const depth of [...due.keys()].sort((a, b) => b - a)) kept.push(...await putBack(vfs, writer, due.get(depth)!));
  return kept;
};

/** Give the nodes at `roots` alone the values other than sharing and owner that `decision` changed on them, as `putBackUnder` does. */
export const putBackValues = async (vfs: Vfs, writer: Access, decision: Decision, roots: { id: string; path: string }[]): Promise<string[]> => {
  const nodes = await vfs.getNodesByIds(READER, roots.map((root) => root.id));
  const kept: string[] = [];
  const due = roots.flatMap(({ id, path }) => {
    const node = nodes.get(id);
    const trail = decision.trails.get(id);
    if (!node || !trail) return [];
    const values = valuesBefore(node, trail);
    kept.push(...values.kept.map((key) => `${path} (${key})`));
    return values.changes.length > 0 ? [{ id, path, changes: values.changes }] : [];
  });
  return [...kept, ...await putBack(vfs, writer, due)];
};
