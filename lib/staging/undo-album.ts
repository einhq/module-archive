/**
 * Undoing the step that made an album (`album undo`): what `album add --create` or
 * `album move --create` put in it goes back to where it was, and the album goes once nothing is left
 * in it. The server recorded what that was (`recordFiled`), so who made the album undoes it too when
 * it is the library's default owner's since, and they may only look at it (`takeBack`).
 */
import type { AlbumUndoResult } from '@archive/media/api';
import { albumAbove } from '@archive/media/album-members';
import { type Command, shq } from '@ein/client';
import { undoJournalEntries, undoneAlready } from '@archive/staging/journal';
import { filedByCaller, forgetFiled, takeBack } from '@archive/staging/ownership';
import { deleteIfEmpty } from '@archive/staging/undo';

const messageOf = (reason: unknown): string => reason instanceof Error ? reason.message : String(reason);

/**
 * Undo the step in which the caller made the album at `path`. The staged files go back first, by
 * their journal entries, then the links are taken out and what was moved in goes back, all with the
 * caller's own authority. What left the album since stays where it is; an album something is left in
 * stays, and is its owner's again. Throws when the caller did not make it so, when it is not theirs
 * to undo any more, and when an entry cannot be undone, each with the album as that left it: run
 * again, it does the rest.
 */
export const undoNewAlbum = async (cmd: Command, path: string): Promise<AlbumUndoResult> => {
  const { vfs } = cmd.sys;
  const { id } = await vfs.get(cmd.access, path, { follow: false });
  const record = await filedByCaller(vfs, cmd.access, id);
  const step = record?.step;
  if (!step) throw new Error(`${path} is not known to be made by you with album add or album move`);
  const result: AlbumUndoResult = { album: path, restored: 0, unlinked: 0, removed: false, failed: [] };

  for (const user of new Set(step.journal.map((entry) => entry.user))) {
    const ids = step.journal.filter((entry) => entry.user === user).map((entry) => entry.id);
    const undone = await undoneAlready(cmd, user, ids);
    const { restoredFiles, failed } = await undoJournalEntries(cmd, user, ids.filter((each) => !undone.has(each)));
    result.restored += restoredFiles;
    for (const { reason, files } of failed) {
      if (!files) throw new Error(reason);
      result.failed.push(...files.map((file) => ({ path: file, error: reason })));
    }
  }
  if (!(await vfs.exists(cmd.access, path, { follow: false }))) return { ...result, removed: true };

  const at = new Map((await vfs.children(cmd.access, path)).map(({ name, node }) => [node.id, `${path}/${name}`]));
  const held = step.placed.flatMap((each) => at.has(each.id) ? [{ ...each, now: at.get(each.id)! }] : []);
  const moves = held.flatMap(({ id, now, from }) => from === undefined ? [] : [{ id, now, from }]);
  const links = held.filter((each) => each.link).map((each) => each.now);
  const { handBack } = await takeBack(cmd, id, path, { moves, inPlace: new Set(moves.map((move) => move.id)), now: at });

  let back: typeof moves = [];
  try {
    const unlinked = links.length > 0 ? await vfs.unlinkMany(cmd.access, links) : [];
    const moved = moves.length > 0 ? await vfs.renameMany(cmd.access, moves.map(({ now, from }) => ({ from: now, to: from })), { failIfExists: true }) : [];
    for (const [settled, paths] of [[unlinked, links], [moved, moves.map((move) => move.now)]] as const) {
      settled.forEach((outcome, i) => {
        if (outcome.status === 'rejected') result.failed.push({ path: paths[i], error: messageOf(outcome.reason) });
      });
    }
    back = moves.filter((_, i) => moved[i].status === 'fulfilled');
    result.unlinked = unlinked.filter((outcome) => outcome.status === 'fulfilled').length;
    result.restored += back.length;
    result.removed = await deleteIfEmpty(cmd, path);
  } finally {
    if (!result.removed) {
      // While the caller may still write the album.
      await cmd.execute(`album-span ${shq(path)}`);
      await handBack();
    }
  }
  if (result.removed) await forgetFiled(vfs, cmd.access, id);
  const told = new Set(result.failed.map((each) => each.path));
  for (const file of record.files) {
    const stays = at.get(file);
    if (stays && !told.has(stays)) result.failed.push({ path: stays, error: 'it was filed there from staging, and no undo brought it back' });
  }

  const seen = new Map<string, string | undefined>();
  const albums = new Set<string>();
  for (const { from } of back) {
    const above = await albumAbove(cmd, from, seen);
    if (above) albums.add(above);
  }
  for (const album of albums) await cmd.execute(`album-span ${shq(album)}`);
  return result;
};
