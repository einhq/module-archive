/**
 * Listing the photos of Google Photos albums staged by archive up to 0.22.23, which noted no more of an
 * album than its title: what the audit trail says lay in each album's folder and has left it since, filed
 * or discarded, beside what lies there still. A photo dropped as a look-alike left its sidecar to the one
 * kept, which the trail tells too. What was trashed and purged since is known by what the trail kept of it.
 */
import type { AuditRecord } from '@ein/api';
import type { TakeoutAlbumRecord } from '@archive/staging/api';
import { SIDECAR_CHILD } from '@archive/media/paired-sidecar';
import { isIndexableMedia } from '@archive/media/event-rules';
import { readCategories } from '@archive/staging/category';
import { albumFilesIn, decideTakeoutAlbum, RECORD_ATTR, recordTakeoutAlbums } from '@archive/staging/takeout-albums';
import { findPhotos, holderOf } from '@archive/staging/takeout-photos';
import { FIRST_ID, READER, readTrail, trailsOf } from '@archive/staging/trail';
import type { Command } from '@ein/client';
import { basename, dirname } from '@std/path';

type Vfs = Command['sys']['vfs'];

/** Nodes read by id at a time. */
const NODES_AT_ONCE = 1000;

/** The last value the trail has of `key` among `records` of a node. */
const lastOf = (records: AuditRecord[], key: string): unknown => {
  for (const { attrs } of records.toReversed()) {
    const change = attrs?.[key];
    if (change) return change.to ?? change.from;
  }
  return undefined;
};

/** The checksum of each of the media files `ids`, one that is gone by the trail; any other node is absent. */
export const checksumsOf = async (vfs: Vfs, ids: Iterable<string>): Promise<Map<string, string>> => {
  const checksums = new Map<string, string>();
  const all = [...new Set(ids)];
  const gone: string[] = [];
  for (let start = 0; start < all.length; start += NODES_AT_ONCE) {
    const chunk = all.slice(start, start + NODES_AT_ONCE);
    const nodes = await vfs.getNodesByIds(READER, chunk);
    for (const id of chunk) {
      const node = nodes.get(id);
      if (!node) gone.push(id);
      else if (typeof node.attrs.sha256 === 'string' && isIndexableMedia(node)) checksums.set(id, node.attrs.sha256);
    }
  }
  for (const [id, records] of await trailsOf(vfs, gone, FIRST_ID)) {
    const attrs = Object.fromEntries(['sha256', 'mimetype', 'size', 'sourceId'].map((key) => [key, lastOf(records, key)]));
    if (typeof attrs.sha256 === 'string' && isIndexableMedia({ id, type: 'file', attrs })) checksums.set(id, attrs.sha256);
  }
  return checksums;
};

/** What the trail says of the photos that lay in each of `folders`, all within the category at `category`, by folder. */
const leftBy = async (vfs: Vfs, category: string, folders: ReadonlySet<string>): Promise<Map<string, TakeoutAlbumRecord>> => {
  const moves = await readTrail(vfs, { op: 'move', pathPrefix: category, nodeTypes: ['file'] });
  const out = moves.filter(({ path, fromPath }) => fromPath !== undefined && folders.has(dirname(fromPath)) && dirname(path) !== dirname(fromPath));
  const checksums = await checksumsOf(vfs, out.map((move) => move.nodeId));

  // A sidecar given to the photo kept says by its `sourceId` which photo that was, and which it was given up by.
  const given = moves.filter(({ path, fromPath }) => basename(path) === SIDECAR_CHILD && fromPath !== undefined && basename(fromPath) === SIDECAR_CHILD && fromPath !== path);
  const pairs = [...(await trailsOf(vfs, [...new Set(given.map((move) => move.nodeId))], FIRST_ID, 'update')).values()].flat().flatMap(({ attrs }) => {
    const { from, to } = attrs?.sourceId ?? {};
    return typeof from === 'string' && typeof to === 'string' ? [{ dropped: from, kept: to }] : [];
  });
  const paired = await checksumsOf(vfs, pairs.flatMap(({ dropped, kept }) => [dropped, kept]));
  const same = new Map(pairs.flatMap(({ dropped, kept }) => {
    const [from, to] = [paired.get(dropped), paired.get(kept)];
    return from !== undefined && to !== undefined && from !== to ? [[from, to]] : [];
  }));

  const albums = new Map<string, TakeoutAlbumRecord>();
  for (const { nodeId, fromPath } of out) {
    const sha256 = checksums.get(nodeId);
    if (sha256 === undefined) continue;
    const folder = dirname(fromPath!);
    const record = albums.get(folder) ?? { photos: [] };
    record.photos.push(sha256);
    albums.set(folder, record);
  }
  for (const record of albums.values()) {
    const photos = new Set(record.photos);
    for (const sha256 of photos) {
      // One kept may have been dropped for another later on.
      const passed = new Set<string>();
      for (let from = sha256; same.has(from) && !passed.has(from); from = same.get(from)!) {
        passed.add(from);
        record.same = { ...record.same, [from]: same.get(from)! };
      }
    }
    record.photos = [...photos];
  }
  return albums;
};

/** What repairing one user's albums did, or without `apply` would do. */
type Repaired = { checked: number; changed: number; photos: number; filed: number; failed: { path: string; error: string }[]; complete: boolean };

/**
 * List the photos of every album of the Google Photos exports staged by `user`, category by category. An album
 * whose photos to be found all lie in a library album of its title is noted as that one. What an album lists
 * already stays, so this can be stopped and run again.
 */
export const repairTakeoutAlbums = async (cmd: Command, user: string, { apply, signal }: { apply: boolean; signal: AbortSignal }): Promise<Repaired> => {
  const { vfs } = cmd.sys;
  const result: Repaired = { checked: 0, changed: 0, photos: 0, filed: 0, failed: [], complete: false };
  for (const category of await readCategories(vfs, cmd.access, user)) {
    if (signal.aborted) return result;
    const recorded = await recordTakeoutAlbums(vfs, cmd.access, category.path, { more: (folders) => leftBy(vfs, category.path, folders), dryRun: !apply });
    result.checked += recorded.checked;
    result.changed += recorded.changed;
    result.photos += recorded.photos;
    result.failed.push(...recorded.failed);
    if (!apply) continue;

    for (const album of await albumFilesIn(vfs, cmd.access, category.path, [{ ref: RECORD_ATTR, op: 'exists' }])) {
      if (signal.aborted) return result;
      if (album.decision) continue;
      try {
        const [{ found }] = await findPhotos(cmd, user, [album.record!]);
        const holder = await holderOf(cmd, found);
        if (!holder || holder.holds < found.length) continue;
        const { id, attrs: { name } } = await vfs.get<{ name?: string }>(cmd.access, holder.path);
        if ((name ?? basename(holder.path)).trim().toLowerCase() !== album.title.trim().toLowerCase()) continue;
        await decideTakeoutAlbum(vfs, cmd.access, album, { album: id });
        result.filed++;
      } catch (error) {
        result.failed.push({ path: album.folder, error: error instanceof Error ? error.message : String(error) });
      }
    }
  }
  result.complete = true;
  return result;
};
