/**
 * Making an album (`album create`, `album add --create`, `trip-album --new`, …): it is made as its
 * creator's, given what it is made for, and then handed over to the owner new albums have.
 */

import { basename, dirname, join } from '@std/path';
import { applyAccessPreference, type Command, type Node, readSettings, resolveDefaultOwnership, shq } from '@ein/client';
import { NODE_TYPE_ALBUM } from '@archive/media/types';

/** What `--access` takes: as the owner's new albums are (`default`), theirs alone, shared, or everyone's. */
export const ACCESS_CHOICES = ['default', 'private', 'shared', 'everyone'] as const;

/** A new album, its creator's until it is handed over. */
export type NewAlbum = {
  id: string;
  path: string;
  /**
   * Give the album to the owner the creator's new albums have, and of what is in it only the
   * creator's own directories named in `folders`, those that are there.
   */
  handOver: (folders?: string[]) => Promise<void>;
};

/**
 * Make an album at `path` titled `name` (its slug by default), shared as the creator's new albums
 * are, or as `access` asks. The configured owner and group may be ones the creator could not give it
 * themselves; the server applies them. It has its group and sharing at once, for what is put in it to
 * be shared alike, but is the creator's until it is handed over, as the default owner's group may only
 * be let look at it. A private album stays its creator's.
 */
export const createAlbum = async (cmd: Command, path: string, name: string | undefined, access: string | undefined, description?: string): Promise<NewAlbum> => {
  if (access !== undefined && !(ACCESS_CHOICES as readonly string[]).includes(access)) throw new Error(`--access is one of ${ACCESS_CHOICES.join(', ')}`);
  // `name` always gets written, defaulting to the slug: search orders albums by name, which
  // silently drops any row that has none.
  const attrs: Record<string, unknown> = { name: name || basename(path) };
  if (description) attrs.description = description;

  // Ownership comes from the system default, narrowed or widened by `access`, or by this person's
  // own preference. Through the settings files rather than cmd.env: the Web UI holds one
  // long-lived shell, so a preference changed in this session would otherwise not apply until the
  // page was reloaded.
  const ownership = await resolveDefaultOwnership(cmd, cmd.access);
  const preference = access === undefined || access === 'default' ? (await readSettings(cmd, cmd.access)).CFG_USER_DEFAULT_ACCESS : access;
  const mode = applyAccessPreference(ownership.mode, preference);

  const { vfs } = cmd.sys;
  const { id } = await vfs.create(cmd.access, NODE_TYPE_ALBUM, dirname(path), basename(path), {
    props: { gid: cmd.access.gid, mode },
    attrs,
  });
  if (preference === 'private') return { id, path, handOver: () => Promise.resolve() };

  /** Give what is at `at` to `uid` as the server, when `guard` lets it. */
  const give = async (at: string, uid: number, guard: (node: Node) => void): Promise<void> => {
    const [outcome] = await vfs.updateMany({ ...cmd.access, admin: true }, [at], { follow: false, props: { uid }, guard });
    if (outcome.status === 'rejected') throw outcome.reason;
  };
  /** Give the album to `uid`, and only while it is what is at `path`. */
  const giveTo = (uid: number): Promise<void> =>
    give(path, uid, (node) => {
      if (node.id !== id) throw new Error(`${path} is not the album that was made`);
    });
  const result = await cmd.execute(`access-set ${shq(path)} --default-owner --no-recursive${preference === 'everyone' ? ' -m g:users:rx' : ''}`);
  if (result.code !== 0) {
    await vfs.unlink(cmd.access, path, dirname(path), { follow: false }).catch(() => undefined);
    throw new Error(result.stderr.trim() || 'failed to apply the default owner');
  }
  const given = await vfs.get({ ...cmd.access, admin: true }, path, { follow: false });
  if (given.id !== id) throw new Error(`${path} is not the album that was made`);
  const owner = given.props.uid;
  if (owner === cmd.access.uid) return { id, path, handOver: () => Promise.resolve() };
  await giveTo(cmd.access.uid);
  return {
    id,
    path,
    handOver: async (folders = []) => {
      for (const folder of folders) {
        const at = join(path, folder);
        if (!(await vfs.exists(cmd.access, at, { follow: false }))) continue;
        await give(at, owner, (node) => {
          if (node.type !== 'directory' || node.props.uid !== cmd.access.uid) throw new Error(`${at} is not a directory of yours`);
        });
      }
      await giveTo(owner);
    },
  };
};

/**
 * Delete the new album `made` when nothing at all is in it, else hand it over after `before`, which
 * is told its id, with its own `folders` (`NewAlbum.handOver`). Answers whether the album stays.
 */
export const settleAlbum = async (cmd: Command, made: NewAlbum, before?: (album: string) => Promise<void>, folders?: string[]): Promise<boolean> => {
  const { vfs } = cmd.sys;
  if ((await vfs.get(cmd.access, made.path, { follow: false })).id !== made.id) throw new Error(`${made.path} is not the album that was made`);
  if ((await vfs.childCount(cmd.access, made.path, { all: true })) === 0) {
    await vfs.unlink(cmd.access, made.path, dirname(made.path), { follow: false });
    return false;
  }
  await before?.(made.id);
  await made.handOver(folders);
  return true;
};

/**
 * Run `complete`, which writes on the new album `made` what it is made with, then hand the album
 * over with its own `folders`, empty or not. When `complete` throws, an album with nothing in it is
 * deleted, and the error thrown.
 */
export const completeAlbum = async (cmd: Command, made: NewAlbum, complete: () => Promise<void>, folders?: string[]): Promise<void> => {
  try {
    await complete();
  } catch (error) {
    // What went wrong first is what the caller is told.
    await settleAlbum(cmd, made, undefined, folders).catch(() => undefined);
    throw error;
  }
  await made.handOver(folders);
};
