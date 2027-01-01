/**
 * The album `highlights` makes: softlinks to what was chosen, and the server's record of how it was
 * made and which links are its own, by which it is chosen for again (`--update`) without undoing what
 * a person did to it since.
 *
 * What is in the album by another link than the recorded ones a person added. What was chosen, or was
 * added when it was last chosen for, and is in it no more a person removed. Links are told by their node ids, so a file that moves, or a link
 * renamed, changes neither.
 */

import { basename } from '@std/path';
import { type Command, matchLinkAccess, type NodeId, shq, verifyAccess } from '@ein/client';
import { ALBUMS_ROOT } from '@archive/paths';
import { withAlbumLock } from '@archive/media/album-lock';
import { albumMembers, everyonesAccess } from '@archive/media/album-members';
import type { HighlightEvent, HighlightsAnswer } from '@archive/media/api';
import { takeName } from '@archive/media/free-name';
import { createAlbum, settleAlbum } from '@archive/media/new-album';
import { COVER_LINK_NAME, HIGHLIGHTS_ORIGIN, NODE_TYPE_ALBUM } from '@archive/media/types';
import { trashRoots } from '@archive/people/person';
import { freePathFor } from '@archive/rename';
import { recordMade, recordRelinked } from '@archive/staging/ownership';
import { readServerRecord, sweepServerRecords, writeServerRecord } from '@archive/staging/server-records';
import { isStagedPath } from '@archive/staging/paths';
import { READER } from '@archive/staging/trail';

/** An event named by `--exclude` or `--include`: as it was typed, and the album or picture that is the path of, or the album it is the slug of. */
export type Asked = { name: string; node?: NodeId };

/** How a choice is made; people, cameras, albums and pictures by node id, which a rename leaves as it is. */
export type HighlightsRecipe = {
  /** A year, a month or a day. */
  period: string;
  owners: NodeId[];
  cameras: NodeId[];
  notCameras: NodeId[];
  /** Whether the staging area of who made the album is chosen from too. */
  staging: boolean;
  exclude: Asked[];
  include: Asked[];
  count: number;
};

/** What came of it: whether the pictures were looked at, and the events shown, with their scores. */
type Outcome = { looked: boolean; events: HighlightEvent[] };

/** The link made for a chosen file. */
type Chosen = { link: NodeId; file: NodeId };

type HighlightsRecord = HighlightsRecipe & Outcome & {
  /** Who made the album. */
  uid: number;
  chosen: Chosen[];
  /** Links taken out by the last run: one that is still there, as when the run was cut off, is no person's. */
  dropped: NodeId[];
  /** The files a person had added. */
  added: NodeId[];
  /** The files a person removed. */
  removed: NodeId[];
  /** The files a run is linking: a link to one, when the run was cut off, is the album's own. */
  linking?: NodeId[];
};

/** Where the server keeps the records, each named by its album's id. Others who see the album may not see all the events named in it. */
const RECORDS = 'highlights';

type Picture = { id: NodeId; path: string };

/** An album of highlights to choose for again. */
type HighlightsAlbum = { id: NodeId; path: string; record: HighlightsRecord };

/** The album at `ref`, a path or a slug, and how it was made. Throws when the caller may not change it, or how is not known. */
export const openHighlights = async (cmd: Command, ref: string): Promise<HighlightsAlbum> => {
  const { vfs } = cmd.sys;
  const { absPath: path } = await vfs.resolveEntry(cmd.access, ref.startsWith('/') ? ref : `${ALBUMS_ROOT}/${ref}`);
  const album = await vfs.get(cmd.access, path);
  if (album.type !== NODE_TYPE_ALBUM) throw new Error(`${path} is a ${album.type}, not an album`);
  if (!verifyAccess(cmd.access, album.props, 'w') || !verifyAccess(cmd.access, album.props, 'x')) throw new Error(`you may not change ${path}`);
  const record = await readServerRecord<HighlightsRecord>(vfs, RECORDS, album.id);
  if (!record) throw new Error(`how ${path} was chosen is not known: make a new album with --album`);
  return { id: album.id, path, record };
};

type AlbumState = {
  /** The files a person added. */
  added: Set<NodeId>;
  /** The files a person removed, whenever that was. */
  removed: Set<NodeId>;
  /** The files of the album's own links that this choice is not made from, as hidden ones, those in another's staging area and what the caller cannot read: they stay. */
  unseen: Set<NodeId>;
  /** The chosen file that is the album's cover. */
  cover?: NodeId;
  /** The album's own links that are in it; one that leads nowhere has no file. */
  own: { link: NodeId; name: string; file?: NodeId }[];
  /** Every file in it. */
  files: Set<NodeId>;
  /** Every name taken in it. */
  names: Set<string>;
};

/** What is in the album, and what a person did to it since it was last chosen for. `staging` is the staging area chosen from too. */
export const stateOf = async (cmd: Command, { path, record }: HighlightsAlbum, staging: string | undefined): Promise<AlbumState> => {
  const { vfs } = cmd.sys;
  // As the server: a link to hidden media is listed for few, and is not removed for that.
  const [entries, { members }, seen] = await Promise.all([
    vfs.children(READER, path, { all: true }),
    albumMembers(cmd, path, READER),
    everyonesAccess(cmd, path).then((access) => albumMembers(cmd, path, access)),
  ]);
  const fileOf = new Map(members.flatMap(({ memberPath, node }) => memberPath ? [[memberPath, node.id] as const] : []));
  const recorded = new Set([...record.chosen.map((each) => each.link), ...record.dropped]);
  const linking = new Set(record.linking);
  const own = entries.flatMap(({ name, node }) => {
    const file = fileOf.get(`${path}/${name}`);
    return recorded.has(node.id) || (file && linking.has(file)) ? [{ link: node.id, name, ...(file ? { file } : {}) }] : [];
  });
  const ownPaths = new Set(own.map(({ name }) => `${path}/${name}`));
  const files = new Set(members.map(({ node }) => node.id));
  const added = new Set(members.filter(({ memberPath }) => !memberPath || !ownPaths.has(memberPath)).map(({ node }) => node.id));
  const open = new Set(seen.members.filter((member) => !isStagedPath(member.path) || (staging && member.path.startsWith(`${staging}/`))).map(({ node }) => node.id));

  const links = new Set(own.map(({ link }) => link));
  const chosen = record.chosen.filter(({ link }) => !links.has(link)).map(({ file }) => file);
  const gone = [...new Set([...chosen, ...record.added])].filter((file) => !files.has(file));
  // A file that went to the trash took itself out of the album.
  const [paths, trashes] = gone.length > 0 ? await Promise.all([vfs.resolveIdPaths(READER, gone), trashRoots(vfs)]) : [new Map<NodeId, string[]>(), []];
  const isKept = (at: string) => !trashes.some((trash) => at.startsWith(`${trash}/`));
  const removed = new Set([...record.removed, ...gone.filter((file) => paths.get(file)?.some(isKept))].filter((file) => !files.has(file)));

  const coverPath = entries.find(({ name }) => name === COVER_LINK_NAME)?.node.props.softlink;
  const cover = members.find((member) => member.path === coverPath)?.node.id;
  return {
    added,
    removed,
    unseen: new Set(own.flatMap(({ file }) => file && !open.has(file) ? [file] : [])),
    ...(cover && !added.has(cover) ? { cover } : {}),
    own,
    files,
    names: new Set(entries.map(({ name }) => name)),
  };
};

/** Link `pictures` in the album at `album`, under names not in `names`. What is linked when one fails is in `made`. */
const linkInto = async (cmd: Command, album: string, pictures: Picture[], names: Set<string>, made: (Chosen & { name: string })[]): Promise<void> => {
  for (const { id: file, path } of pictures) {
    const name = takeName(basename(path), names);
    const link = await cmd.sys.vfs.create(cmd.access, 'softlink', album, name, { props: { uid: cmd.access.uid, gid: cmd.access.gid, mode: 0o777, softlink: path } });
    made.push({ link: link.id, file, name });
  }
};

const chosenOf = (links: Chosen[]): Chosen[] => links.map(({ link, file }) => ({ link, file }));

/**
 * Make a new library album titled `name` of links to `pictures`, chosen by `recipe`, and answer its
 * path. A staged file is linked like any other and stays staged: whoever may not enter that staging
 * area does not see it in the album until it is filed, when the link follows it. `album undo` takes
 * the album back.
 */
export const makeHighlights = async (
  cmd: Command,
  name: string,
  sharing: string | undefined,
  pictures: Picture[],
  recipe: HighlightsRecipe,
  outcome: Outcome,
): Promise<string> => {
  const { vfs } = cmd.sys;
  const paths = pictures.map((picture) => picture.path);
  const album = await createAlbum(cmd, await freePathFor(vfs, cmd.access, 'album', name, 'Highlights'), name, sharing);
  const record = (id: string) => recordMade(cmd, { id, path: album.path }, { ids: new Set(), linked: new Set(paths), journal: [] });
  try {
    await vfs.update(cmd.access, album.path, { attrs: { origin: HIGHLIGHTS_ORIGIN } });
    const made: (Chosen & { name: string })[] = [];
    await linkInto(cmd, album.path, pictures, new Set(), made);
    await writeServerRecord(
      vfs,
      RECORDS,
      album.id,
      { uid: cmd.access.uid, ...recipe, ...outcome, chosen: chosenOf(made), dropped: [], added: [], removed: [] } satisfies HighlightsRecord,
    );
    await sweepServerRecords(vfs, RECORDS);
    // A link to hidden media is listed and counted only for whoever may read it.
    await matchLinkAccess(vfs, paths);
    await cmd.execute(`album-span ${shq(album.path)}`);
  } catch (error) {
    // What went wrong first is what the caller is told.
    await settleAlbum(cmd, album, record).catch(() => undefined);
    throw error;
  }
  await settleAlbum(cmd, album, record);
  return album.path;
};

/**
 * Make the album's own links those to `pictures`, chosen by `recipe` when `before` was in the album: new ones are linked, and links to
 * what is no longer chosen are taken out, with the cover when it is one of those. What a person
 * added stays, and what they removed, also since `pictures` were chosen, stays out.
 */
export const updateHighlights = async (
  cmd: Command,
  album: HighlightsAlbum,
  before: AlbumState,
  staging: string | undefined,
  pictures: Picture[],
  recipe: HighlightsRecipe,
  outcome: Outcome,
): Promise<NonNullable<HighlightsAnswer['updated']>> => {
  const { vfs } = cmd.sys;
  const { id, path, record } = album;
  const { updated, paths, failed } = await withAlbumLock(id, async () => {
    if (JSON.stringify(await readServerRecord(vfs, RECORDS, id)) !== JSON.stringify(record)) throw new Error(`${path} was chosen for again meanwhile: try again`);
    const state = await stateOf(cmd, { ...album, record: { ...record, added: [...record.added, ...before.added] } }, staging);
    const wanted = new Set(pictures.map((picture) => picture.id).filter((file) => !state.added.has(file)));
    const isKept = (file: NodeId | undefined): file is NodeId => file !== undefined && (wanted.has(file) || state.unseen.has(file));
    const kept = state.own.flatMap(({ link, file }) => isKept(file) ? [{ link, file }] : []);
    const drop = state.own.filter(({ file }) => !isKept(file));
    const fresh = pictures.filter((picture) => !state.files.has(picture.id) && !state.removed.has(picture.id));

    const made: (Chosen & { name: string })[] = [];
    try {
      if (fresh.length > 0) await writeServerRecord(vfs, RECORDS, id, { ...record, linking: fresh.map((picture) => picture.id) } satisfies HighlightsRecord);
      await linkInto(cmd, path, fresh, state.names, made);
      // Before any link is taken out: one that is gone without the record saying so would be a person's doing.
      await writeServerRecord(
        vfs,
        RECORDS,
        id,
        {
          uid: record.uid,
          ...recipe,
          ...outcome,
          chosen: [...kept, ...chosenOf(made)],
          dropped: drop.map(({ link }) => link),
          added: [...state.added],
          removed: [...state.removed],
        } satisfies HighlightsRecord,
      );
    } catch (error) {
      await vfs.unlinkMany(cmd.access, made.map(({ name }) => `${path}/${name}`)).catch(() => undefined);
      await writeServerRecord(vfs, RECORDS, id, record).catch(() => undefined);
      throw error;
    }
    const names = drop.map(({ name }) => name);
    if (state.cover && drop.some(({ file }) => file === state.cover)) names.push(COVER_LINK_NAME);
    const taken = names.length > 0 ? await vfs.unlinkMany(cmd.access, names.map((name) => `${path}/${name}`)) : [];
    const unlinked = new Set(drop.filter((_, i) => taken[i].status === 'fulfilled').map(({ link }) => link));
    await recordRelinked(cmd, id, unlinked, made.map(({ link, name }) => ({ id: link, name })));
    const failed = taken.find((outcome) => outcome.status === 'rejected');
    return {
      failed,
      updated: { linked: made.length, unlinked: unlinked.size, added: state.added.size, removed: state.removed.size },
      paths: fresh.map((picture) => picture.path),
    };
  });
  // A link to hidden media is listed and counted only for whoever may read it.
  await matchLinkAccess(vfs, paths);
  await cmd.execute(`album-span ${shq(path)}`);
  if (failed) throw failed.reason;
  return updated;
};
