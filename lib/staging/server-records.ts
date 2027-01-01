/**
 * What the server writes down of staging and albums for itself, a JSON file per node id in a directory of
 * `/var/lib/archive`. The files are the administrator's alone: what they say decides whose something
 * becomes or what an undo puts back, so no member may write them. The audit trail leaves `/var` out.
 */
import { ADMIN_ACCESS, type Command } from '@ein/client';

type Vfs = Command['sys']['vfs'];

const ROOT = ['/var', 'lib', 'archive'] as const;

/** A node id, which names a record: ids come from files members may write too, and must lead nowhere else. */
const NODE_ID = /^[0-9A-HJKMNP-TV-Z]{26}$/;

/** The directory of the records of one kind. */
export const recordsPath = (kind: string): string => `${ROOT.join('/')}/${kind}`;

const own = { uid: ADMIN_ACCESS.uid, gid: ADMIN_ACCESS.gid };

/** The directory of the records of one kind, made when it is not there. */
export const ensureRecords = async (vfs: Vfs, kind: string): Promise<string> => {
  let at: string = ROOT[0];
  for (const name of [...ROOT.slice(1), kind]) {
    await vfs.ensure(ADMIN_ACCESS, 'directory', at, name, { props: { ...own, mode: name === kind ? 0o700 : 0o755 } });
    at = `${at}/${name}`;
  }
  return at;
};

/** Write the record of the node `id`, replacing the one it has. */
export const writeServerRecord = async (vfs: Vfs, kind: string, id: string, record: unknown): Promise<void> => {
  if (!NODE_ID.test(id)) throw new Error(`not a node id: ${id}`);
  const at = await ensureRecords(vfs, kind);
  await vfs.ensure(ADMIN_ACCESS, 'file', at, id, { props: { ...own, mode: 0o600, tier: 'db' }, attrs: { mimetype: 'application/json' } });
  await vfs.rewrite(ADMIN_ACCESS, `${at}/${id}`, () => JSON.stringify(record));
};

/** The record of the node `id`; one that cannot be read is none. */
export const readServerRecord = async <T>(vfs: Vfs, kind: string, id: string): Promise<T | undefined> => {
  const path = `${recordsPath(kind)}/${id}`;
  if (!NODE_ID.test(id) || !(await vfs.exists(ADMIN_ACCESS, path))) return undefined;
  try {
    const handle = await vfs.open(ADMIN_ACCESS, path, { mode: 'r' });
    try {
      return JSON.parse(await new Response(handle.readable).text()) as T;
    } finally {
      await handle.close();
    }
  } catch {
    return undefined;
  }
};

/** Delete the record of the node `id`, if there is one. */
export const dropServerRecord = async (vfs: Vfs, kind: string, id: string): Promise<void> => {
  const path = `${recordsPath(kind)}/${id}`;
  if (NODE_ID.test(id) && await vfs.exists(ADMIN_ACCESS, path)) await vfs.unlink(ADMIN_ACCESS, path, recordsPath(kind));
};

/** Delete the records of one kind whose node is gone. When that cannot be told, they stay for the next time: it fails nothing. */
export const sweepServerRecords = async (vfs: Vfs, kind: string): Promise<void> => {
  if (!(await vfs.exists(ADMIN_ACCESS, recordsPath(kind)))) return;
  const recorded = (await vfs.children(ADMIN_ACCESS, recordsPath(kind), { attrs: [] })).map((child) => child.name);
  // Core up to 0.3.23 throws for a node that is gone while a folder of another machine is mounted.
  const there = await vfs.getParentLinksByIds({ ...ADMIN_ACCESS, seesHidden: true }, recorded).catch(() => undefined);
  if (!there) return;
  const gone = recorded.filter((id) => !there.get(id)?.length).map((id) => `${recordsPath(kind)}/${id}`);
  if (gone.length > 0) await vfs.unlinkMany(ADMIN_ACCESS, gone);
};
