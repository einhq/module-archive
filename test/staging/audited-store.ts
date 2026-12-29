/**
 * The store of a test's archive, taken hold of where its writes are recorded: to end a piece of work in the
 * middle, as a process that dies does, and to record as an earlier release did.
 */
import type { AuditRecord } from '@ein/api';
import type { NodeVFS } from '@ein/testing';

/** What of a store its writes go through. */
type Written = { appendAudit(records: AuditRecord[], ...more: unknown[]): Promise<void>; beginTransaction(): Promise<unknown> };

/** The store the archive's nodes are in, below the router-only root. */
const storeOf = (vfs: NodeVFS): Written => {
  type Inner = { store: Written & { auditing?: boolean }; mountpoints: { vfs: Inner }[] };
  const inner = vfs as unknown as Inner;
  return inner.store.auditing ? inner.store : inner.mountpoints.find((mount) => mount.vfs.store?.auditing)!.vfs.store;
};

/** Run `work` with every write refused once `after` were made, as if the process ended there. Answers how many were made. */
export const stoppedAfter = async (vfs: NodeVFS, after: number, work: () => Promise<unknown>): Promise<number> => {
  const store = storeOf(vfs);
  const { appendAudit, beginTransaction } = store;
  let writes = 0;
  store.appendAudit = async (...args) => {
    await appendAudit.apply(store, args);
    writes++;
  };
  store.beginTransaction = () => writes >= after ? Promise.reject(new Error('stopped')) : beginTransaction.apply(store);
  try {
    await work().catch(() => {});
    return writes;
  } finally {
    store.appendAudit = appendAudit;
    store.beginTransaction = beginTransaction;
  }
};

/** Record every journal entry made from here as archive up to 0.22.23 did: with no id of its decision. */
export const withoutDecisions = (vfs: NodeVFS): void => {
  const store = storeOf(vfs);
  const { appendAudit } = store;
  const plain = ({ decision, ...record }: AuditRecord): AuditRecord => record.path.includes('/staging/journal/') || decision === undefined ? record : { ...record, decision };
  store.appendAudit = (records, ...more) => appendAudit.call(store, records.map(plain), ...more);
};
