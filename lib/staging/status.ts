/**
 * `staging status`: one user's staging area in numbers, read without writing anything. Listing the
 * categories alone counts nothing in them. Counted, each category costs one aggregate within its
 * directory and one read of its organizer's checkpoint; the destinations one batched read; what was decided, one aggregate over the journal for every
 * category; what waits in it outside the groups, two queries; and the albums of Google Photos exports
 * in it, one aggregate.
 */
import type { StagingAlbumRef, StagingCategoryInfo, StagingCategoryStatus, StagingFileCounts, StagingList, StagingStatus, StagingWaiting } from '@archive/staging/api';
import { AWAITS_INTERPRETING } from '@archive/media/event-rules';
import { GEDCOM_MIMETYPE } from '@archive/people/gedcom-import';
import type { Command } from '@ein/client';
import { nodeOwnership, systemDay, verifyAccess } from '@ein/client';
import { CATEGORY_ATTR, type CategoryEntry, readCategories } from '@archive/staging/category';
import { journalTotals } from '@archive/staging/journal';
import { readOrganizerSummary } from '@archive/staging/organizer';
import { categoryAlbumsPath, DEFAULT_CATEGORY, stagingRoots, uploadPathFor } from '@archive/staging/paths';
import { DECISION_ATTR, RECORD_ATTR } from '@archive/staging/takeout-albums';
import { basename } from '@std/path';

type Vfs = Command['sys']['vfs'];
type Access = Command['access'];

/** The mimetype prefixes (six characters, as the aggregate groups them) of what counts as media. */
const MEDIA_PREFIXES = new Set(['image/', 'video/', 'audio/']);

/** The attrs one of which a picture has once its camera is known, or someone has answered for it. */
const CAMERA_MISSING = ['cameraPath', 'cameraManual', 'cameraDismissed'].map((ref) => ({ ref, op: 'missing' as const }));

/**
 * The staged originals within `path` counted by kind, in one aggregate, with `user`'s exact copies
 * and look-alikes among them. A derived file (a rendition, a version) is not an original, and a file's own
 * children are not within the category. An empty media file is never indexed, and neither is a
 * deferred exact copy, so neither counts as waiting for it. Media still to be interpreted counts as
 * neither undated nor without a camera, which is not known of it yet.
 */
const countCategory = async (vfs: Vfs, access: Access, user: string, path: string): Promise<StagingFileCounts> => {
  const findingsOf = (kind: string, where: string) => [
    { ref: { path: ['duplicate', 'inbox'] }, op: 'eq' as const, value: user },
    { ref: { path: ['duplicate', 'kind'] }, op: 'eq' as const, value: kind },
    { ref: { path: ['duplicate', 'where'] }, op: 'eq' as const, value: where },
  ];
  const buckets = await vfs.aggregate(access, {
    within: path,
    types: ['file'],
    where: [{ ref: 'sourceId', op: 'missing' }],
    group: [{ ref: 'mimetype', prefixLength: 6 }],
    sum: 'size',
    counts: {
      indexing: [{ ref: 'indexedAt', op: 'missing' }, { ref: 'size', op: 'ne', value: 0 }, { ref: { path: ['duplicate', 'deferred'] }, op: 'missing' }],
      indexed: [{ ref: 'indexedAt', op: 'exists' }],
      undated: [{ ref: 'indexedAt', op: 'exists' }, { ref: 'takenAtUtc', op: 'missing' }],
      interpreting: AWAITS_INTERPRETING,
      noCamera: [{ ref: 'indexedAt', op: 'exists' }, ...CAMERA_MISSING],
      interpretingNoCamera: [...AWAITS_INTERPRETING, ...CAMERA_MISSING],
      library: findingsOf('exact', 'library'),
      inbox: findingsOf('exact', 'inbox'),
      nearLibrary: findingsOf('near', 'library'),
      nearInbox: findingsOf('near', 'inbox'),
    },
  });
  const counts: StagingFileCounts = {
    files: 0,
    other: 0,
    indexing: 0,
    indexed: 0,
    interpreting: 0,
    undated: 0,
    noCamera: 0,
    bytes: 0,
    copies: { library: 0, inbox: 0 },
    near: { library: 0, inbox: 0 },
  };
  for (const bucket of buckets) {
    counts.bytes += bucket.sum ?? 0;
    if (!MEDIA_PREFIXES.has(bucket.key[0])) {
      counts.other += bucket.count;
      continue;
    }
    counts.files += bucket.count;
    counts.indexing += bucket.counts?.indexing ?? 0;
    counts.indexed += bucket.counts?.indexed ?? 0;
    const interpreting = bucket.counts?.interpreting ?? 0;
    counts.interpreting += interpreting;
    counts.undated += (bucket.counts?.undated ?? 0) - interpreting;
    if (bucket.key[0] !== 'audio/') counts.noCamera += (bucket.counts?.noCamera ?? 0) - (bucket.counts?.interpretingNoCamera ?? 0);
    counts.copies.library += bucket.counts?.library ?? 0;
    counts.copies.inbox += bucket.counts?.inbox ?? 0;
    counts.near.library += bucket.counts?.nearLibrary ?? 0;
    counts.near.inbox += bucket.counts?.nearInbox ?? 0;
  }
  return counts;
};

/** How many waiting files of each kind a category's status lists. */
const WAITING_LIMIT = 100;

/**
 * What waits in the category at `path` for an answer rather than a group (`StagingWaiting`): two
 * queries within it, by the mark `track-stage` leaves and the type `gedcom-stage` gives.
 */
const waitingIn = async (vfs: Vfs, access: Access, path: string): Promise<StagingWaiting> => {
  const pathsWhere = async (where: Parameters<Vfs['query']>[1]['where']) =>
    (await vfs.query(access, { types: ['file'], where, within: path, limit: WAITING_LIMIT })).map((entry) => entry.absPath).sort((a, b) => a.localeCompare(b));
  const [routes, trees] = await Promise.all([
    pathsWhere([{ ref: 'trackPending', op: 'eq', value: true }]),
    pathsWhere([{ ref: 'mimetype', op: 'eq', value: GEDCOM_MIMETYPE }]),
  ]);
  return { routes, trees };
};

/** How many albums of the Google Photos exports in the category at `path` nobody has decided on, and how many are ignored. */
const countTakeoutAlbums = async (vfs: Vfs, access: Access, path: string): Promise<StagingCategoryStatus['takeoutAlbums']> => {
  const [counts] = await vfs.aggregate(access, {
    within: path,
    types: ['file'],
    where: [{ ref: RECORD_ATTR, op: 'exists' }],
    group: [{ column: 'type' }],
    counts: { open: [{ ref: DECISION_ATTR, op: 'missing' }], ignored: [{ ref: { path: [DECISION_ATTR, 'ignored'] }, op: 'exists' }] },
  });
  return { open: counts?.counts?.open ?? 0, ignored: counts?.counts?.ignored ?? 0 };
};

/** The albums `ids` name, as references, by id; one the asker cannot see or that is gone is absent. */
export const albumRefs = async (vfs: Vfs, access: Access, ids: string[]): Promise<Map<string, StagingAlbumRef>> => {
  const refs = new Map<string, StagingAlbumRef>();
  if (ids.length === 0) return refs;
  const [nodes, paths] = await Promise.all([vfs.getNodesByIds(access, ids), vfs.resolveIdPaths(access, ids)]);
  for (const [id, node] of nodes) {
    const path = paths.get(id)?.[0];
    if (!path) continue;
    const attrs = node.attrs as { name?: string; timeStart?: string; timeEnd?: string; mediaCount?: number };
    refs.set(id, {
      id,
      path,
      title: typeof attrs.name === 'string' && attrs.name ? attrs.name : basename(path),
      ...(typeof attrs.timeStart === 'string' ? { timeStart: attrs.timeStart } : {}),
      ...(typeof attrs.timeEnd === 'string' ? { timeEnd: attrs.timeEnd } : {}),
      ...(typeof attrs.mediaCount === 'number' ? { count: attrs.mediaCount } : {}),
      ownership: nodeOwnership(node),
      writable: verifyAccess(access, node.props, 'w'),
    });
  }
  return refs;
};

/** `category` of `user`'s without what it holds; its upload folder is that of `day`. */
const categoryInfo = (user: string, category: CategoryEntry, day: string): StagingCategoryInfo => ({
  name: category.name,
  id: category.id,
  path: category.path,
  albumsPath: categoryAlbumsPath(user, category.name),
  uploadPath: uploadPathFor(category.path, day),
  label: category.settings.label,
  settings: category.settings,
});

/** The status of each of `categories` of `user`'s, in order, one category at a time. */
export const categoryStatuses = async (
  vfs: Vfs,
  access: Access,
  user: string,
  categories: CategoryEntry[],
  at = new Date(),
): Promise<StagingCategoryStatus[]> => {
  const day = systemDay(at.getTime());
  const decided = await journalTotals(vfs, access, user);
  const statuses: StagingCategoryStatus[] = [];
  for (const category of categories) {
    const info = categoryInfo(user, category, day);
    const [counts, organizer, waiting, takeoutAlbums] = await Promise.all([
      countCategory(vfs, access, user, category.path),
      readOrganizerSummary(vfs, access, info.albumsPath),
      waitingIn(vfs, access, category.path),
      countTakeoutAlbums(vfs, access, category.path),
    ]);
    statuses.push({ ...info, counts, organizer, decided: decided.get(category.name) ?? { filed: 0, discarded: 0 }, waiting, takeoutAlbums });
  }
  return statuses;
};

/** `user`'s staging area and the categories `names` names, every one when it names none; one there is not is an error. */
const readArea = async (vfs: Vfs, access: Access, user: string, names: string[]) => {
  const all = await readCategories(vfs, access, user);
  const unknown = names.filter((name) => !all.some((category) => category.name === name));
  if (unknown.length > 0) throw new Error(`no category ${unknown.join(', ')}`);
  const inbox = all.find((category) => category.name === DEFAULT_CATEGORY);
  const initialized = inbox !== undefined && inbox.attrs[CATEGORY_ATTR] !== undefined &&
    await vfs.exists(access, categoryAlbumsPath(user, DEFAULT_CATEGORY));
  return {
    area: { user, initialized, stagingPath: stagingRoots(user).stagingPath, defaultCategory: DEFAULT_CATEGORY },
    categories: names.length > 0 ? all.filter((category) => names.includes(category.name)) : all,
  };
};

/** `user`'s staging area (`StagingStatus`), with the categories `names` names or every one. */
export const stagingStatus = async (vfs: Vfs, access: Access, user: string, names: string[] = [], at = new Date()): Promise<StagingStatus> => {
  const { area, categories } = await readArea(vfs, access, user, names);
  return { ...area, categories: await categoryStatuses(vfs, access, user, categories, at) };
};

/** `user`'s staging area and its categories without what they hold (`StagingList`): a few reads, however much is staged. */
export const stagingList = async (vfs: Vfs, access: Access, user: string, names: string[] = [], at = new Date()): Promise<StagingList> => {
  const { area, categories } = await readArea(vfs, access, user, names);
  const day = systemDay(at.getTime());
  return { ...area, categories: categories.map((category) => categoryInfo(user, category, day)) };
};
