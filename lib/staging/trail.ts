/**
 * Reading back from the audit trail what a decision did. Every write a decision makes carries its id
 * (`Command.forDecision`), and no member can write the trail. An undo's writes are recorded as a decision
 * of its own, with the record that made the undone decision's journal entry as their `cause`, so one cut
 * off is finished by running it again: what it did is in the trail too.
 */
import { ADMIN_ACCESS, type Command, type Node } from '@ein/client';
import type { AuditChange, AuditQuery, AuditRecord } from '@ein/api';
import { isAdministrator } from '@archive/staging/administrators';
import { dirname } from '@std/path';

type Vfs = Command['sys']['vfs'];
type Access = Command['access'];

/** The server itself, reading what is hidden too. */
export const READER: Access = { ...ADMIN_ACCESS, seesHidden: true };

/** Records read from the trail at a time. */
const PAGE = 1000;

/** Nodes whose records are read at a time. */
const NODES_AT_ONCE = 500;

/** The least id there is: a read after it is the whole trail, oldest first. */
export const FIRST_ID = '0'.repeat(26);

/** Every record `query` names, oldest first, those after the record `from` only when given. */
export const readTrail = async (vfs: Vfs, query: AuditQuery, from = FIRST_ID): Promise<AuditRecord[]> => {
  const records: AuditRecord[] = [];
  for (let after = from;;) {
    const page = await vfs.audit(ADMIN_ACCESS, { ...query, after, limit: PAGE });
    records.push(...page);
    if (page.length < PAGE) return records;
    after = page[page.length - 1].id;
  }
};

/** The records of each of the nodes `ids` after the record `from`, of `op` alone when given, oldest first; a node with none is absent. */
export const trailsOf = async (vfs: Vfs, ids: string[], from: string, op?: AuditQuery['op']): Promise<Map<string, AuditRecord[]>> => {
  const trails = new Map<string, AuditRecord[]>();
  for (let start = 0; start < ids.length; start += NODES_AT_ONCE) {
    for (const record of await readTrail(vfs, { nodeIds: ids.slice(start, start + NODES_AT_ONCE), op }, from)) {
      const records = trails.get(record.nodeId);
      if (records) records.push(record);
      else trails.set(record.nodeId, [record]);
    }
  }
  return trails;
};

/** What a decision did to one node (`done`), and what undoing it has done (`undone`), oldest first. */
export type Trail = { id: string; type: string; done: AuditRecord[]; undone: AuditRecord[] };

/** A decision as the trail has it: the record that made its journal entry, what it and its undos did, by node, and whose undos settle what is back (`isSettledBy`). */
export type Decision = { made: AuditRecord; trails: Map<string, Trail>; undoers: ReadonlySet<number> };

/** The record that made the node `id`. */
export const recordOfMaking = async (vfs: Vfs, id: string): Promise<AuditRecord | undefined> => (await vfs.audit(ADMIN_ACCESS, { nodeId: id, op: 'create', limit: 1 }))[0];

/**
 * Whether `record` is a write of the decision whose journal entry was made by the record `made`: with its id, by who made the entry or
 * by the server for them. A command it ran may have been a function of theirs, but nobody else's writes are its.
 */
export const isOfDecision = (made: AuditRecord, record: AuditRecord): boolean =>
  record.decision === made.decision && (record.uid === made.uid || record.uid === ADMIN_ACCESS.uid);

/**
 * Whether what `record`, a write of an undo of `decision`, gave back counts as given back: what has changed since is then
 * somebody's choice, and stays. Whoever else may write in the journal can run an undo too. That says where things went, but not
 * that the owner had them back.
 */
export const isSettledBy = ({ undoers }: Pick<Decision, 'undoers'>, record: AuditRecord): boolean => undoers.has(record.uid);

/**
 * Those of `uids` whose undos settle what is back of the decision whose journal entry was made by the record `made`, when `caller`
 * undoes it: the caller, who made the entry, whose staging area it is in, and administrators.
 */
const undoersAmong = async (vfs: Vfs, made: AuditRecord, caller: Access, uids: Iterable<number>): Promise<Set<number>> => {
  const home = dirname(dirname(dirname(made.path)));
  const undoers = new Set([caller.uid, made.uid, (await vfs.get(READER, home)).props.uid]);
  for (const uid of new Set(uids).difference(undoers)) if (await isAdministrator(vfs, uid)) undoers.add(uid);
  return undoers;
};

/**
 * What the decision whose journal entry, `<home>/staging/journal/<entry>`, was made by the record `made` did (`isOfDecision`), and its
 * undos, whoever ran them, for `caller` to undo it; the entry itself is left out.
 */
export const readDecision = async (vfs: Vfs, made: AuditRecord, caller: Access): Promise<Decision> => {
  const trails = new Map<string, Trail>();
  const add = (record: AuditRecord, list: 'done' | 'undone') => {
    if (record.nodeId === made.nodeId) return;
    const trail = trails.get(record.nodeId) ?? { id: record.nodeId, type: record.nodeType, done: [], undone: [] };
    trail[list].push(record);
    trails.set(record.nodeId, trail);
  };
  for (const record of await readTrail(vfs, { decision: made.decision })) if (isOfDecision(made, record)) add(record, 'done');
  // What a pipeline did because of the entry has the same cause, and no decision.
  const undone = (await readTrail(vfs, { cause: made.id }, made.id)).filter((record) => record.decision !== undefined);
  for (const record of undone) add(record, 'undone');
  const undoers = await undoersAmong(vfs, made, caller, undone.map((record) => record.uid));
  return { made, trails, undoers };
};

/** Values as JSON, an empty access list being none. */
export const same = (key: string, a: unknown, b: unknown): boolean => {
  const plain = (value: unknown) => key === 'acl' && Array.isArray(value) && value.length === 0 ? undefined : value ?? undefined;
  return JSON.stringify(plain(a)) === JSON.stringify(plain(b));
};

/** Whether the trail kept only the size of a value. */
export const isTooLarge = (value: unknown): boolean => typeof value === 'object' && value !== null && (value as { truncated?: unknown }).truncated === true;

export type Part = 'props' | 'attrs';

/** Each value `records` changed, oldest change first. */
export const changesIn = (records: AuditRecord[]): { part: Part; key: string; changes: AuditChange[] }[] => {
  const found = new Map<string, { part: Part; key: string; changes: AuditChange[] }>();
  for (const record of records) {
    if (record.op !== 'update') continue;
    for (const part of ['props', 'attrs'] as const) {
      for (const [key, change] of Object.entries(record[part] ?? {})) {
        const name = `${part} ${key}`;
        const value = found.get(name) ?? { part, key, changes: [] };
        value.changes.push(change);
        found.set(name, value);
      }
    }
  }
  return [...found.values()];
};

/** One value to set, as long as it is still `expected`. */
export type Change = { part: Part; key: string; expected: unknown; value: unknown };

/** What to change on the node `id`, at `path`. */
export type Due = { id: string; path: string; changes: Change[] };

/** Make the changes of each of `due` as `writer`, each only while it is that node and its values are as expected. Answers the paths refused. */
export const putBack = async (vfs: Vfs, writer: Access, due: Due[]): Promise<string[]> => {
  const settled = await vfs.updateEach(
    writer,
    due.map(({ id, path, changes }) => {
      const of = (part: Part, none: (key: string) => unknown) =>
        Object.fromEntries(changes.filter((change) => change.part === part).map(({ key, value }) => [key, value ?? none(key)]));
      return {
        ref: path,
        follow: false,
        props: of('props', (key) => key === 'acl' ? [] : undefined),
        attrs: of('attrs', () => null),
        guard: (node: Node) => {
          const isExpected = node.id === id && changes.every(({ part, key, expected }) => same(key, (node[part] as Record<string, unknown>)[key], expected));
          if (!isExpected) throw new Error('changed since');
        },
      };
    }),
  );
  return due.flatMap(({ path }, i) => settled[i].status === 'rejected' ? [path] : []);
};
