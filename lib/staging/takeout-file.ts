/**
 * Making an album of a Google Photos export a library album (`takeout-album create`), or adding its
 * photos to one that is there (`add`). Its photos are found wherever they are by now
 * (`@archive/staging/takeout-photos`): those only in staging are filed into the album, and those the
 * library has already are linked in it where they lie.
 *
 * Each album is one decision with one journal entry, made before anything changes, so `staging undo`
 * takes the links out, puts the staged files back, deletes an album it made and nobody has put anything
 * else in, and leaves the export's album to be decided on again.
 */
import type { TakeoutAlbumFiled } from '@archive/staging/api';
import { albumMembers } from '@archive/media/album-members';
import { takeName } from '@archive/media/free-name';
import { createAlbum, type NewAlbum, settleAlbum } from '@archive/media/new-album';
import { freePathFor } from '@archive/rename';
import { takenNames } from '@archive/sources';
import { AUTO_ORIGIN } from '@archive/staging/auto-album';
import { applyFiling, filesWord, planFiling } from '@archive/staging/file';
import { createJournalEntry, finishJournalEntry, journalTitle } from '@archive/staging/journal';
import { recordLeft } from '@archive/staging/left-groups';
import { followNewAlbum } from '@archive/staging/match';
import { recordMade } from '@archive/staging/ownership';
import { isStagedPath } from '@archive/staging/paths';
import { decideTakeoutAlbum, takeoutAlbumAt } from '@archive/staging/takeout-albums';
import { fileOf, findPhotos } from '@archive/staging/takeout-photos';
import { type Command, matchLinkAccess, shq } from '@ein/client';
import { monotonicUlid } from '@std/ulid';
import { basename, resolve } from '@std/path';

/** Where an album's photos go. */
type Destination =
  | { into: string }
  | {
    /** The new album's title; Google's by default. */
    name?: string;
    /** What it says of itself; Google's by default. */
    description?: string;
    /** As `staging promote --access`. */
    access?: 'private' | 'unshared' | 'default';
  };

/** An album files are put in: the node, and the directory its members lie in. */
type Target = { id: string; path: string; dir: string };

/**
 * Make the export's album at `folder` the library album `to` says. A photo that album holds already is
 * left alone, and one that is neither in staging nor in the library is counted as missing. Throws, with
 * nothing changed, when none of its photos is to be found. When they are all in the album already, that
 * is noted and nothing else is done.
 */
export const fileTakeoutAlbum = async (cmd: Command, folder: string, to: Destination, dryRun = false): Promise<TakeoutAlbumFiled> => {
  const { vfs } = cmd.sys;
  const album = await takeoutAlbumAt(vfs, cmd.access, folder);
  const { user, category } = album;

  let target: Target | undefined;
  let title: string;
  const held = new Set<string>();
  if ('into' in to) {
    const path = resolve(cmd.cwd, to.into);
    if (isStagedPath(path)) throw new Error(`${path} is in staging, not in the library`);
    const { album: node, containerPath, members } = await albumMembers(cmd, path);
    if (node.attrs.origin === AUTO_ORIGIN) throw new Error(`${path} is a suggested group, not a library album`);
    for (const member of members) held.add(member.node.id);
    title = typeof node.attrs.name === 'string' && node.attrs.name ? node.attrs.name : basename(path);
    target = { id: node.id, path, dir: containerPath };
  } else title = to.name?.trim() || album.title;

  const [{ found, missing }] = await findPhotos(cmd, user, [album.record!]);
  const staged: string[] = [];
  const linked: string[] = [];
  let already = 0;
  for (const photo of found) {
    if (photo.library.some((twin) => held.has(twin.id))) already++;
    else (photo.library.length > 0 ? linked : staged).push(fileOf(photo, album.folder).path);
  }
  if (found.length === 0) throw new Error(`none of the photos of ${album.title} is in staging or in the library any more`);

  const path = target?.path ?? await freePathFor(vfs, cmd.access, 'album', title, 'Album');
  const result: TakeoutAlbumFiled = {
    path: album.folder,
    album: { path, title, created: target === undefined },
    journal: null,
    filed: staged.length,
    linked: linked.length,
    already,
    missing,
    failed: [],
  };
  if (dryRun) return result;
  if (target && staged.length + linked.length === 0) {
    await decideTakeoutAlbum(vfs, cmd.access, album, { album: target.id });
    return result;
  }

  // Every write from here has the decision's id, by which it is undone (`undoByTrail`).
  const deciding = cmd.forDecision(monotonicUlid());
  const plan = await planFiling(cmd, staged, target?.dir ?? path);
  const what = [
    ...(staged.length > 0 ? [filesWord(staged.length)] : []),
    ...(linked.length > 0 ? [`${linked.length.toLocaleString('en')} from the library`] : []),
  ].join(' and ');
  const entry = await createJournalEntry(vfs, deciding.access, user, {
    category,
    action: 'file',
    files: staged.length,
    ...(linked.length > 0 ? { linked: linked.length } : {}),
    summary: `${what} → ${target ? await journalTitle(vfs, cmd.access, path, title) : title}`,
    ...(target ? { albums: [target.id] } : 'access' in to && to.access === 'private' ? { share: 'private' as const } : {}),
  });
  result.journal = entry.id;

  let made: NewAlbum | undefined;
  /** Hand the new album over, or delete it again when nothing got in it. */
  const settle = (album: NewAlbum): Promise<boolean> =>
    settleAlbum(
      deciding,
      album,
      () => recordMade(deciding, album, { ids: new Set(plan.moves.map((move) => move.id)), linked: new Set(linked), journal: [{ user, id: entry.id }] }),
    );
  let state: 'done' | 'partial' = 'partial';
  try {
    if (!target) {
      const { access, description } = to as Exclude<Destination, { into: string }>;
      made = await createAlbum(deciding, path, title, access === 'unshared' ? 'private' : access, description ?? album.description);
      target = { id: made.id, path, dir: path };
    }
    await recordLeft(vfs, cmd.access, entry.node, plan.groups, made ? { made: made.id } : { into: (await vfs.get(cmd.access, target.dir)).id });

    if (staged.length > 0) {
      const filed = await applyFiling(deciding, plan, target);
      result.failed = filed.failed;
      result.filed = filed.filed.length;
    }
    if (linked.length > 0) {
      const used = await takenNames(vfs, cmd.access, target.dir);
      const { uid, gid } = cmd.access;
      await vfs.createTree(
        deciding.access,
        target.dir,
        linked.map((softlink) => ({ type: 'softlink', name: takeName(basename(softlink), used), props: { uid, gid, mode: 0o777, softlink } })),
      );
      // A link to hidden media is listed and counted only for whoever may read that.
      await matchLinkAccess(vfs, linked);
    }
    if (result.failed.length === 0) await decideTakeoutAlbum(vfs, deciding.access, album, { album: target.id });

    if (!made || await settle(made)) await deciding.execute(`album-span ${shq(path)}`);
    else result.album = null;
    if (result.album?.created) await followNewAlbum(deciding, user, category, path);
    if (result.failed.length === 0) state = 'done';
    return result;
  } catch (error) {
    // What went wrong first is what the caller is told.
    if (made && await vfs.exists(cmd.access, path)) await settle(made).catch(() => undefined);
    throw error;
  } finally {
    await finishJournalEntry(vfs, deciding.access, entry, { state, ...(target ? { albums: [target.id] } : {}), ...(made ? { created: [made.id] } : {}) });
  }
};
