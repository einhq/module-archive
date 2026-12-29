/**
 * One photo taking another's place in the library: everything that leads to the old one leads to the new
 * one. Links to it follow a move (`vfs.renameMany`), so the new one goes where the old one was, and then to
 * its own name (`takeOver`). What names the old one by its id is told here: the stacks of the albums that
 * show it (`restack`) and the share links that open it (`moveShareLinks`). So are the portraits cut from
 * it, which lead to one of its faces (`leadPortraits`).
 *
 * Each can be run again, and does nothing once it is done.
 */
import { ADMIN_ACCESS, type Command, EVENTS_NODE_PATH, isHiddenMode, matchLinkAccess, shq } from '@ein/client';
import { COVER_LINK_NAME } from '@ein/paths';
import { basename, dirname } from '@std/path';
import { ulid } from '@std/ulid';
import { withAlbumLock } from '@archive/media/album-lock';
import { MEDIA_EVENTS } from '@archive/media/event-rules';
import { FACE_CROP_NAME } from '@archive/media/face-crop';
import { MEDIA_STACKS_ATTR, parseAlbumMediaStacks, replaceInMediaStacks } from '@archive/media/media-stacks';
import { type RegionAttrs, regionsPathOf } from '@archive/media/regions';
import { NODE_TYPE_ALBUM, NON_MEMBER_LINK_NAMES } from '@archive/media/types';
import { writePersonCover } from '@archive/people/cover';
import { NODE_TYPE_PERSON } from '@archive/people/person';
import { isStagingGroup } from '@archive/staging/paths';
import { READER } from '@archive/staging/trail';

type Vfs = Command['sys']['vfs'];
type Access = Command['access'];

/** The lone child of an imported album that holds its members. */
const FILES_DIR = 'files';

/** Links to one photo read at most. */
const LINKS_MAX = 100_000;

/** Give the file `id` at `from` the path `to`, every link to it following, as long as it is that file and nothing is there. */
export const moveTo = async (vfs: Vfs, access: Access, id: string, from: string, to: string, { relink = true } = {}): Promise<void> => {
  const guard = (node: { id: string }) => {
    if (node.id !== id) throw new Error(`something else is at ${from} now`);
  };
  const [moved] = await vfs.renameMany(access, [{ from, to, guard }], { failIfExists: true, relink });
  if (moved.status === 'rejected') throw moved.reason;
};

/**
 * Have what leads to `place`, where nothing is any more, lead to the file `id`, which is at `at` in the same
 * folder: it goes there, and then to `name`, the path it is to have, with every link. Without such links it only gets that path.
 */
export const takeOver = async (vfs: Vfs, access: Access, id: string, at: string, place: string, name: string): Promise<void> => {
  let now = at;
  const isLedTo = async () => !(await vfs.exists(READER, place, { follow: false })) && (await vfs.findLinksUnder(READER, [place], 1)).length > 0;
  for (const to of now !== place && await isLedTo() ? [place, name] : [name]) {
    if (to === now) continue;
    await moveTo(vfs, access, id, now, to);
    now = to;
  }
};

/**
 * Take away each link to `file` that lies beside one to `photo`, as somebody's stars and a label's photos do, `file`
 * being about to take the other's place: the one to `photo` will lead to it.
 */
export const dropDoubles = async (vfs: Vfs, writer: Access, file: string, photo: string): Promise<void> => {
  const [folders, own] = await Promise.all([photo, file].map(async (path) => (await vfs.findLinks(READER, [path], LINKS_MAX)).map(({ absPath }) => absPath)));
  const beside = new Set(folders.map((path) => dirname(path)));
  const doubles = own.filter((path) => beside.has(dirname(path)));
  if (doubles.length > 0) await vfs.unlinkMany(writer, doubles);
};

/** A library album that shows a photo: by a link to it (`isLinked`), or by holding it. */
type Showing = { id: string; path: string; isLinked: boolean };

/** The library albums that show what is, or was, at one of `paths`. */
export const albumsShowing = async (vfs: Vfs, paths: string[]): Promise<Showing[]> => {
  const folders = new Map(paths.map((path) => [dirname(path), false]));
  for (const { absPath } of await vfs.findLinks(READER, paths, LINKS_MAX)) {
    if (!NON_MEMBER_LINK_NAMES.includes(basename(absPath)) && !folders.has(dirname(absPath))) folders.set(dirname(absPath), true);
  }
  const albums = new Map<string, Showing>();
  for (const [folder, isLinked] of folders) {
    for (const at of basename(folder) === FILES_DIR ? [folder, dirname(folder)] : [folder]) {
      const node = await vfs.get(READER, at).catch(() => undefined);
      if (node?.type !== NODE_TYPE_ALBUM || isStagingGroup(at)) continue;
      if (!albums.has(node.id)) albums.set(node.id, { id: node.id, path: at, isLinked });
      break;
    }
  }
  return [...albums.values()];
};

/**
 * Have the stacks of `albums` say of the photo `to` what they say of `from`, both being in the album. A hidden photo comes
 * into none, since everyone who reads an album reads its stacks.
 */
export const restack = async (vfs: Vfs, writer: Access, albums: Showing[], from: string, to: string): Promise<void> => {
  const photo = (await vfs.getNodesByIds(READER, [to])).get(to);
  if (!photo || isHiddenMode(photo.props.mode)) return;
  for (const album of albums) {
    await withAlbumLock(album.id, async () => {
      const stacks = parseAlbumMediaStacks((await vfs.get<Record<string, unknown>>(READER, album.path)).attrs[MEDIA_STACKS_ATTR]);
      const next = stacks && replaceInMediaStacks(stacks, from, to);
      if (next) await vfs.update(writer, album.path, { attrs: { [MEDIA_STACKS_ATTR]: next } });
    });
  }
};

/**
 * Have the portraits cut from a face on the photo at `path` show the same person's face as that is on it now. A
 * person with no face on it gets another portrait, when there is one.
 */
export const leadPortraits = async (vfs: Vfs, writer: Access, path: string): Promise<void> => {
  const regionsPath = regionsPathOf(path);
  const links = (await vfs.findLinksUnder(READER, [regionsPath], LINKS_MAX)).filter((link) => basename(link.absPath) === COVER_LINK_NAME);
  if (links.length === 0) return;
  const regions = await vfs.exists(READER, regionsPath) ? await vfs.children<RegionAttrs>(READER, regionsPath) : [];
  const shown = new Map(regions.map(({ name, node }) => [`${regionsPath}/${name}/${FACE_CROP_NAME}`, node.attrs.personId]));
  for (const { absPath, target } of links) {
    const person = await vfs.get(READER, dirname(absPath), { follow: false }).catch(() => undefined);
    if (person?.type !== NODE_TYPE_PERSON || shown.get(target) === person.id) continue;
    const [crop] = [...shown].find(([, personId]) => personId === person.id) ?? [];
    if (crop === undefined) await writePersonCover(vfs, writer, dirname(absPath));
    else {
      await vfs.update(writer, absPath, { follow: false, props: { softlink: crop } });
      await matchLinkAccess(vfs, [crop]);
    }
  }
};

/** Say of each of `albums` that its photos changed, which a link that leads to another one does not. */
export const announceMembers = async (vfs: Vfs, albums: Showing[]): Promise<void> => {
  if (albums.length === 0) return;
  const events = await vfs.open(ADMIN_ACCESS, EVENTS_NODE_PATH, { mode: 'a' });
  try {
    const encoder = new TextEncoder();
    for (const { id, path } of albums) {
      const fact = { id: ulid(), type: MEDIA_EVENTS.albumMembersChanged, subject: path, nodeId: id, time: Date.now(), source: 'staging replace', data: { cause: 'replace' } };
      await events.write(encoder.encode(`${JSON.stringify(fact)}\n`));
    }
  } finally {
    await events.close();
  }
};

/** A share link that opens a photo: when and by whom it was made, and whether only they may say what it opens. */
type OpenedBy = { id: string; createdAt: number; createdBy: number; isTheirs: boolean };

/** The share links that open the node `id`. */
export const shareLinksTo = async (vfs: Vfs, id: string): Promise<OpenedBy[]> => {
  const links = await vfs.query(READER, { types: ['share-link'], where: [{ ref: 'target', op: 'eq', value: id }], limit: LINKS_MAX });
  return links.map(({ absPath, node }) => {
    const { createdAt, createdBy, as, page, sockets } = node.attrs as { createdAt: number; createdBy: number; as?: number; page?: string; sockets?: true };
    return { id: basename(absPath), createdAt, createdBy, isTheirs: as !== undefined || page !== undefined || sockets === true };
  });
};

/** Have each of the share links `ids` open the photo at `path`. Answers those that do not, with why. */
export const moveShareLinks = async (cmd: Command, ids: string[], path: string): Promise<{ id: string; error: string }[]> => {
  const failed: { id: string; error: string }[] = [];
  for (const id of ids) {
    const moved = await cmd.execute(`share-link move ${shq(id)} ${shq(path)}`);
    if (moved.code !== 0) failed.push({ id, error: moved.stderr.trim() || 'the share link was not moved' });
  }
  return failed;
};
