/**
 * A period's highlights: a few of its photos and videos that together show all of it.
 *
 * What there is to choose from (`highlightCandidates`) is the library's dated originals of the
 * period, narrowed to chosen cameras: the ones named, and those the named people owned on the day.
 * Choosing (`pickHighlights`) goes by when a picture was taken, the album it lies in, whose faces
 * are in it and what the caller starred; nothing judges how good a picture is.
 */

import { basename } from '@std/path';
import { type Command, isRawMimetype, matchLinkAccess, type NodeId, shq, unlistedRoots, withoutHidden } from '@ein/client';
import { ALBUMS_ROOT } from '@archive/paths';
import { listCameras, OWNERS_DIR } from '@archive/camera/camera';
import type { DatedMedia, HighlightsAnswer } from '@archive/media/api';
import { takeName } from '@archive/media/free-name';
import { createAlbum, settleAlbum } from '@archive/media/new-album';
import { datedMediaOf, NOT_A_DERIVATIVE } from '@archive/media/on-this-day';
import { REGION_TYPE } from '@archive/media/regions';
import { HIGHLIGHTS_ORIGIN } from '@archive/media/types';
import { datePart, readRelationDir } from '@archive/people/genealogy';
import { trashRoots } from '@archive/people/person';
import { freePathFor } from '@archive/rename';
import { recordMade } from '@archive/staging/ownership';
import { isStagedPath } from '@archive/staging/paths';
import { classifyItem } from '@archive/staging/strategy';

/** Rows per query page. */
const PAGE = 2000;
const DAY_MS = 86_400_000;
/** Pictures no further apart than this are one moment, which gives one highlight. */
const BURST_MS = 10_000;
/** Within a day, a picture this near one already chosen waits for the others. */
const NEAR_MS = 10 * 60_000;
/** A longer video is no highlight unless it is starred. */
const VIDEO_SECONDS = 60;
/** Faces beyond this many make a picture no better. */
const FACES_COUNTED = 3;

export type Candidate = {
  media: DatedMedia;
  /** When it was taken, in milliseconds. */
  at: number;
  /** The day it was taken, by its wall clock. */
  day: string;
  /** What it belongs with: the album it lies in, or its day. */
  event: string;
  /** How many of the people looked for are in it. */
  faces: number;
  starred: boolean;
  /** Whether it is still in staging. */
  staged: boolean;
};

type HighlightsScope = {
  /** The first and last day, `YYYY-MM-DD`, by the wall clock. */
  from: string;
  to: string;
  /** People whose cameras count, and whose faces are favoured. */
  owners: { path: string; id: NodeId }[];
  /** Cameras that count, by path. */
  cameras: string[];
  /** Cameras that do not, by path, also for a starred picture. */
  notCameras: string[];
  /** The staging area to choose from too, by path. */
  staging?: string;
  /** What the caller starred, by path. */
  stars: ReadonlySet<string>;
};

/** A stretch of days; an end may be only a year or a month, which then counts whole. */
type Span = { from?: string; to?: string };

const covers = ({ from, to }: Span, day: string): boolean =>
  (!from || day.slice(0, datePart(from).length) >= datePart(from)) && (!to || day.slice(0, datePart(to).length) <= datePart(to));

/** When each camera counts, by its path; undefined when every picture does. */
const cameraSpans = async (cmd: Command, scope: HighlightsScope): Promise<Map<string, Span[]> | undefined> => {
  if (scope.owners.length === 0 && scope.cameras.length === 0) return undefined;
  const spans = new Map<string, Span[]>(scope.cameras.map((camera) => [camera, [{}]]));
  if (scope.owners.length === 0) return spans;
  const owners = new Set(scope.owners.map((owner) => owner.path));
  await Promise.all((await listCameras(cmd)).map(async ({ path }) => {
    const owned = (await readRelationDir(cmd.sys.vfs, cmd.access, path, OWNERS_DIR)).filter((owner) => owners.has(owner.target));
    if (owned.length > 0) spans.set(path, [...spans.get(path) ?? [], ...owned]);
  }));
  return spans;
};

/** How many of the people `owners` are in each file, or of anybody known when there are none, by the file's id. */
const facesByFile = async (cmd: Command, owners: HighlightsScope['owners']): Promise<Map<string, number>> => {
  const buckets = await cmd.sys.vfs.aggregate(cmd.access, {
    types: [REGION_TYPE],
    where: [
      owners.length > 0 ? { ref: 'personId', op: 'in', value: owners.map((owner) => owner.id) } : { ref: 'personId', op: 'exists' },
      { ref: 'fileId', op: 'exists' },
    ],
    group: [{ ref: 'fileId' }, { ref: 'personId' }],
  });
  const faces = new Map<string, number>();
  for (const { key: [file] } of buckets) faces.set(file, (faces.get(file) ?? 0) + 1);
  return faces;
};

const eventOf = (path: string, day: string): string => {
  const [album, ...below] = path.startsWith(`${ALBUMS_ROOT}/`) ? path.slice(ALBUMS_ROOT.length + 1).split('/') : [];
  return below.length > 0 ? `${ALBUMS_ROOT}/${album}` : day;
};

/**
 * What may be chosen from, oldest first, and how many were left out for their camera. Hidden media,
 * trashes, screenshots and renditions are never in it, nor staging but the one area `scope` names. A starred picture is, whatever
 * camera took it, but for one of `notCameras`.
 */
export const highlightCandidates = async (cmd: Command, scope: HighlightsScope): Promise<{ candidates: Candidate[]; left: HighlightsAnswer['left'] }> => {
  const { vfs } = cmd.sys;
  const access = withoutHidden(cmd.access);
  const [spans, faces, unlisted, trashes] = await Promise.all([cameraSpans(cmd, scope), facesByFile(cmd, scope.owners), unlistedRoots(vfs), trashRoots(vfs)]);
  const candidates: Candidate[] = [];
  const left = { otherCamera: 0, noCamera: 0 };
  // The index is by instant and the period by wall clock, which are at most a day apart.
  const instant = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS).toISOString().replace('.000Z', 'Z');
  let after: { value: string | null; id: NodeId } | undefined;
  for (;;) {
    const rows = await vfs.query(access, {
      types: ['file'],
      where: [{ ref: 'takenAtUtc', op: 'gte', value: instant(scope.from, -1) }, { ref: 'takenAtUtc', op: 'lt', value: instant(scope.to, 2) }, NOT_A_DERIVATIVE],
      notWithin: [...unlisted.filter((root) => root !== scope.staging), ...trashes],
      orderBy: { ref: 'takenAtUtc', dir: 'asc' },
      after,
      limit: PAGE,
    });
    for (const row of rows) {
      const attrs = row.node.attrs as { takenAtSource?: string; cameraPath?: string; duration?: number };
      const media = datedMediaOf(row, '');
      const day = (media.takenAt ?? media.takenAtUtc).slice(0, 10);
      const mimetype = media.mimetype ?? '';
      const video = mimetype.startsWith('video/');
      if (day < scope.from || day > scope.to || !(video || mimetype.startsWith('image/'))) continue;

      const camera = attrs.cameraPath;
      const starred = scope.stars.has(row.absPath);
      if (camera && scope.notCameras.includes(camera)) {
        left.otherCamera++;
        continue;
      }
      if (!starred) {
        const names = row.absPath.split('/');
        const name = names.pop()!;
        const { takenAtSource } = attrs;
        if (classifyItem({ name, mimetype, width: media.width, height: media.height, takenAtSource, cameraPath: camera, folderNames: names }) === 'screenshot') continue;
        if (video && (attrs.duration ?? 0) > VIDEO_SECONDS) continue;
        if (spans && !camera) {
          left.noCamera++;
          continue;
        }
        if (spans && !spans.get(camera!)?.some((span) => covers(span, day))) {
          left.otherCamera++;
          continue;
        }
      }
      candidates.push({
        media,
        at: Date.parse(media.takenAtUtc),
        day,
        event: eventOf(row.absPath, day),
        faces: faces.get(row.id) ?? 0,
        starred,
        staged: isStagedPath(row.absPath),
      });
    }
    if (rows.length < PAGE) return { candidates, left };
    const last = rows[rows.length - 1];
    after = { value: last.sortValue, id: last.id };
  }
};

/** How much a picture is preferred to another of its day: by the faces in it, a developed picture before its RAW, and one in the library before its staged copy. */
const worth = ({ media, faces, staged }: Candidate): number => Math.min(faces, FACES_COUNTED) - (isRawMimetype(media.mimetype ?? '') ? 0.5 : 0) - (staged ? 0.25 : 0);

const grouped = (items: Candidate[], keyOf: (item: Candidate) => string): Candidate[][] => [...Map.groupBy(items, keyOf).values()];

/**
 * One list of `groups`, each an ordered list, any start of which is shared among them by the square
 * root of their sizes: a group four times as large gets twice as many, and a small one is not lost.
 */
const interleave = (groups: Candidate[][]): Candidate[] =>
  groups
    .flatMap((group) => group.map((item, index) => ({ item, turn: (index + 1) / Math.sqrt(group.length) })))
    .sort((a, b) => a.turn - b.turn || a.item.at - b.item.at)
    .map(({ item }) => item);

/** A day's pictures, best first, those near in time to a better one after the rest. */
const spreadDay = (day: Candidate[]): Candidate[] => {
  const ahead: Candidate[] = [];
  const near: Candidate[] = [];
  for (const item of day.toSorted((a, b) => worth(b) - worth(a) || a.at - b.at)) {
    (ahead.some((other) => Math.abs(other.at - item.at) < NEAR_MS) ? near : ahead).push(item);
  }
  return [...ahead, ...near];
};

const spread = (items: Candidate[]): Candidate[] =>
  interleave(grouped(items, (item) => item.event).map((event) => interleave(grouped(event, (item) => item.day).map(spreadDay))));

/**
 * At most `count` of `candidates`, which come oldest first, in that order: every starred one while
 * there is room, then one of each burst, spread over the albums and days they are from.
 */
export const pickHighlights = (candidates: Candidate[], count: number): Candidate[] => {
  const moments: Candidate[][] = [];
  for (const item of candidates) {
    const moment = moments.at(-1);
    if (moment && item.at - moment.at(-1)!.at <= BURST_MS) moment.push(item);
    else moments.push([item]);
  }
  const starred = spread(candidates.filter((item) => item.starred));
  const rest = moments
    .filter((moment) => !moment.some((item) => item.starred))
    .map((moment) => moment.reduce((best, item) => worth(item) > worth(best) ? item : best));
  return [...starred, ...spread(rest)].slice(0, count).sort((a, b) => a.at - b.at || a.media.path.localeCompare(b.media.path));
};

/**
 * Make a new library album titled `name` of links to the files at `paths`, and answer its path. A
 * staged file is linked like any other and stays staged: whoever may not enter that staging area
 * does not see it in the album until it is filed, when the link follows it. `album undo` takes the
 * album back.
 */
export const albumOfLinks = async (cmd: Command, name: string, paths: string[], sharing: string | undefined): Promise<string> => {
  const { vfs } = cmd.sys;
  const album = await createAlbum(cmd, await freePathFor(vfs, cmd.access, 'album', name, 'Highlights'), name, sharing);
  const record = (id: string) => recordMade(cmd, { id, path: album.path }, { ids: new Set(), linked: new Set(paths), journal: [] });
  try {
    await vfs.update(cmd.access, album.path, { attrs: { origin: HIGHLIGHTS_ORIGIN } });
    const used = new Set<string>();
    for (const path of paths) {
      await vfs.create(cmd.access, 'softlink', album.path, takeName(basename(path), used), {
        props: { uid: cmd.access.uid, gid: cmd.access.gid, mode: 0o777, softlink: path },
      });
    }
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
