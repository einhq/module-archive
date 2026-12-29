/**
 * Filings and discards recorded as archive up to 0.22.23 did: the journal entry has a plan that undoes it and no
 * decision id, and of a filing the server has its own record of whose the files were and what the entry said.
 */
import type { GroupSnapshot, SharedAlike, StagingJournalAttrs, StagingUndoPlan } from '@archive/staging/api';
import { leftGroupsOf } from '@archive/staging/left-groups';
import { defaultOwnerOf, type FiledRecord, PINNED_ATTR } from '@archive/staging/ownership';
import { stagingRoots } from '@archive/staging/paths';
import { writeServerRecord } from '@archive/staging/server-records';
import { READER } from '@archive/staging/trail';
import type { Node } from '@ein/client';
import { ADMIN_ACCESS, type NodeVFS } from '@ein/testing';
import { withoutDecisions } from './audited-store.ts';

type Access = Parameters<NodeVFS['get']>[0];
type Tree = Map<string, Node[]>;

/** What each node at or under `root` holds, by its id, as `access` lists it; what a softlink leads to is left out. */
const treeOf = async (vfs: NodeVFS, access: Access, root: string): Promise<Tree> => {
  const tree: Tree = new Map();
  let level = [{ path: root, id: (await vfs.get(ADMIN_ACCESS, root)).id }];
  while (level.length > 0) {
    const listings = await vfs.childrenMany(access, level.map((each) => each.path), { all: true });
    const below: typeof level = [];
    listings.forEach((listing, i) => {
      if (listing.status === 'rejected' || tree.has(level[i].id)) return;
      tree.set(level[i].id, listing.value.map((child) => child.node));
      for (const { name, node } of listing.value) if (node.props.softlink === undefined) below.push({ path: `${level[i].path}/${name}`, id: node.id });
    });
    level = below;
  }
  return tree;
};

/** The staging area of `user` before a decision: its files as the server and as the caller see them, and who owns it. */
const areaOf = async (vfs: NodeVFS, access: Access, user: string) => {
  const { filesPath, homePath } = stagingRoots(user);
  const all = await treeOf(vfs, READER, filesPath);
  return {
    at: Date.now(),
    all,
    seen: await treeOf(vfs, access, filesPath),
    nodes: new Map([...all.values()].flat().map((node) => [node.id, node])),
    uid: (await vfs.get(ADMIN_ACCESS, homePath)).props.uid,
    defaultOwner: await defaultOwnerOf(vfs, access),
  };
};
type Area = Awaited<ReturnType<typeof areaOf>>;

const sharingOf = ({ props: { mode, gid, acl } }: Node) => ({ mode, gid, ...(acl && acl.length > 0 ? { acl } : {}) });

/** The sharing of what the folders `ids` hold, as a plan has it: what is pinned left out with all below it, and what is under a file. */
const insideOf = (area: Area, ids: string[]): SharedAlike[] => {
  const inside: SharedAlike[] = [];
  const seen = new Set<string>();
  for (let level = ids; level.length > 0;) {
    const found = level.flatMap((id) => area.seen.get(id) ?? []).filter((node) => {
      if (node.attrs[PINNED_ATTR] === true || seen.has(node.id)) return false;
      seen.add(node.id);
      return true;
    });
    inside.push(...found.map((node) => ({ ids: [node.id], ...sharingOf(node) })));
    level = found.filter((node) => node.type !== 'file' && node.props.softlink === undefined).map((node) => node.id);
  }
  return inside;
};

/** Which of the files `ids`, of what the folders among them hold and of what is stored under them were the area's owner's. */
const theirsOf = (area: Area, ids: string[]): { files: string[]; under: string[] } => {
  const isTheirs = (node: Node) => node.props.uid === area.uid;
  const isFolder = (node: Node) => node.type === 'directory' && node.props.softlink === undefined;
  const filed = new Map<string, Node>();
  const add = (nodes: Node[]) => {
    for (const node of nodes) {
      if (filed.has(node.id)) continue;
      filed.set(node.id, node);
      if (isFolder(node)) add((area.all.get(node.id) ?? []).filter((child) => child.props.softlink === undefined));
    }
  };
  add(ids.map((id) => area.nodes.get(id)!));
  const files = [...filed.values()].filter(isTheirs);
  const under: string[] = [];
  for (let level = files.filter((node) => node.type !== 'directory'); level.length > 0;) {
    level = level.flatMap((node) => area.all.get(node.id) ?? []).filter(isTheirs);
    under.push(...level.map((node) => node.id));
  }
  return { files: files.map((node) => node.id), under };
};

const digestOf = async (body: string): Promise<string> =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(body)))].map((byte) => byte.toString(16).padStart(2, '0')).join('');

/**
 * Record every filing and discard made from here on `vfs` as archive up to 0.22.23 did. What it wrote before a decision is
 * written here as the decision ends, from what was there before and the moves the audit trail has of it.
 */
export const decideAsOlderRelease = (vfs: NodeVFS): void => {
  withoutDecisions(vfs);
  const create = vfs.create.bind(vfs);
  const update = vfs.update.bind(vfs);
  const deciding = new Map<string, { id: string; area: Area }>();

  const writeAsOlder = async (path: string, entry: string, area: Area, decision: string, attrs: StagingJournalAttrs): Promise<void> => {
    const moves = (await vfs.audit(ADMIN_ACCESS, { decision, op: 'move', limit: 1000 })).reverse();
    const left = await leftGroupsOf(vfs, entry);
    const groups = (left?.groups ?? []).map(({ members: _, ...group }): GroupSnapshot => group);
    const body = async (plan: StagingUndoPlan) => {
      const text = JSON.stringify(plan);
      await vfs.rewrite(ADMIN_ACCESS, path, () => text);
      return text;
    };
    if (attrs.action === 'discard' || attrs.action === 'dedupe') {
      const trash = moves.find((move) => move.path.includes('/.trash/'))?.path;
      await body({ kind: 'trashed', home: trash?.slice(0, trash.indexOf('/.trash/')) ?? stagingRoots(attrs.inbox).homePath, batches: attrs.batches ?? [], groups });
      return;
    }
    const filed = moves.filter((move) => area.nodes.has(move.nodeId));
    const ids = filed.map((move) => move.nodeId);
    const became = groups.find((group) => group.id === left?.becomes);
    const text = await body({
      kind: 'filed',
      moves: filed.map(({ nodeId, fromPath, path }) => ({ id: nodeId, from: fromPath!, to: path, ...sharingOf(area.nodes.get(nodeId)!) })),
      inside: insideOf(area, ids.filter((id) => area.nodes.get(id)!.type !== 'file')),
      groups: groups.filter((group) => group !== became),
      ...(became
        ? {
          group: {
            id: became.id,
            from: became.path,
            to: moves.find((move) => move.nodeId === became.id)!.path,
            attrs: became.attrs,
            props: became.props,
            links: became.links,
          },
        }
        : {}),
    });
    if (area.uid === ADMIN_ACCESS.uid) return;
    const filing = { digest: await digestOf(text), albums: attrs.albums ?? [], created: attrs.created ?? [] };
    const record: FiledRecord = area.defaultOwner === area.uid
      ? { uid: area.uid, at: area.at, files: [], filing, kept: true }
      : { uid: area.uid, at: area.at, ...theirsOf(area, ids), filing };
    await writeServerRecord(vfs, 'filed', entry, record);
  };

  vfs.create = (async (...args: Parameters<NodeVFS['create']>) => {
    const [access, , , , options] = args;
    const journal = options?.attrs?.stagingJournal as StagingJournalAttrs | undefined;
    const isUndoneByPlan = journal !== undefined && ['promote', 'file', 'discard', 'dedupe'].includes(journal.action);
    const area = isUndoneByPlan ? await areaOf(vfs, access, journal.inbox) : undefined;
    const node = await create(...args);
    if (area) deciding.set(`${args[2]}/${args[3]}`, { id: node.id, area });
    return node;
  }) as NodeVFS['create'];
  vfs.update = (async (...args: Parameters<NodeVFS['update']>) => {
    const [access, path, change] = args as [Access, string, Parameters<NodeVFS['update']>[2]];
    const attrs = change?.attrs?.stagingJournal as StagingJournalAttrs | undefined;
    const entry = attrs && deciding.get(path);
    if (entry) {
      deciding.delete(path);
      await writeAsOlder(path, entry.id, entry.area, access.decision!, attrs);
    }
    return await update(...args);
  }) as NodeVFS['update'];
};
