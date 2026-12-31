/**
 * A period's highlights: a few of its photos and videos that together show what was memorable in it.
 *
 * What there is to choose from (`highlightCandidates`) is the library's dated originals of the
 * period, narrowed to chosen cameras: the ones named, and those the named people owned on the day.
 * Choosing among them is `@archive/media/highlight-events`; here is what it reads, and the album.
 */

import { basename } from '@std/path';
import { type Command, matchLinkAccess, type NodeId, shq, unlistedRoots, withoutHidden } from '@ein/client';
import { TAGS_ROOT } from '@ein/paths';
import { ALBUMS_ROOT } from '@archive/paths';
import { listCameras, OWNERS_DIR } from '@archive/camera/camera';
import type { HighlightsAnswer } from '@archive/media/api';
import type { Candidate, Person } from '@archive/media/highlight-events';
import { takeName } from '@archive/media/free-name';
import { createAlbum, settleAlbum } from '@archive/media/new-album';
import { datedMediaOf, NOT_A_DERIVATIVE } from '@archive/media/on-this-day';
import { HIGHLIGHTS_ORIGIN } from '@archive/media/types';
import { datePart, readRelationDir } from '@archive/people/genealogy';
import { isUnnamed, trashRoots } from '@archive/people/person';
import type { PersonNodeAttrs } from '@archive/people/person';
import { freePathFor } from '@archive/rename';
import { recordMade } from '@archive/staging/ownership';
import { nodesAt } from '@archive/staging/nodes-at';
import { isStagedPath } from '@archive/staging/paths';
import { readSignals } from '@archive/staging/signals';
import { classifyItem } from '@archive/staging/strategy';

/** Rows per query page. */
const PAGE = 2000;
const DAY_MS = 86_400_000;
/** A longer video is no highlight unless it is starred. */
const VIDEO_SECONDS = 60;
/** How much someone who is none of the owners counts beside them. */
const OTHERS_WEIGHT = 0.4;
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

const albumOf = (path: string): string | undefined => {
  const [album, ...below] = path.startsWith(`${ALBUMS_ROOT}/`) ? path.slice(ALBUMS_ROOT.length + 1).split('/') : [];
  return below.length > 0 ? `${ALBUMS_ROOT}/${album}` : undefined;
};

/**
 * What may be chosen from, oldest first, and how many were left out for their camera. Hidden media,
 * trashes, screenshots and renditions are never in it, nor staging but the one area `scope` names. A starred picture is, whatever
 * camera took it, but for one of `notCameras`.
 */
export const highlightCandidates = async (cmd: Command, scope: HighlightsScope): Promise<{ candidates: Candidate[]; left: HighlightsAnswer['left'] }> => {
  const { vfs } = cmd.sys;
  const access = withoutHidden(cmd.access);
  const [spans, unlisted, trashes] = await Promise.all([cameraSpans(cmd, scope), unlistedRoots(vfs), trashRoots(vfs)]);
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
      const album = albumOf(row.absPath);
      candidates.push({
        id: row.id,
        media,
        at: Date.parse(media.takenAtUtc),
        day,
        ...(camera ? { camera } : {}),
        ...(album ? { album } : {}),
        persons: [],
        starred,
        staged: isStagedPath(row.absPath),
      });
    }
    if (rows.length < PAGE) {
      await addSignals(cmd, candidates);
      return { candidates, left };
    }
    const last = rows[rows.length - 1];
    after = { value: last.sortValue, id: last.id };
  }
};

/** Say of each candidate who is in it and where it was taken. */
const addSignals = async (cmd: Command, candidates: Candidate[]): Promise<void> => {
  const { vfs } = cmd.sys;
  const signals = await readSignals(vfs, cmd.access, candidates.map((item) => item.id));
  const places = new Map<NodeId, string>();
  const positions = [...signals.values()].flatMap((signal) => signal.positionId ?? []);
  for (let i = 0; i < positions.length; i += PAGE) {
    for (const [id, node] of await vfs.getNodesByIds<{ poi?: string; city?: string }>(cmd.access, positions.slice(i, i + PAGE))) {
      const place = node.attrs.city ?? node.attrs.poi;
      if (place) places.set(id, place);
    }
  }
  for (const item of candidates) {
    const signal = signals.get(item.id);
    if (!signal) continue;
    item.persons = signal.persons;
    if (signal.point) [item.lat, item.lng] = [signal.point.lat, signal.point.lng];
    const place = places.get(signal.positionId ?? '');
    if (place) item.place = place;
  }
};

/**
 * The named people in the candidates and how much each counts: `owners` in full and others less, or
 * without owners each by the share of the days they are seen on.
 */
export const highlightPeople = async (cmd: Command, candidates: Candidate[], owners: NodeId[]): Promise<Map<NodeId, Person>> => {
  const days = new Map<NodeId, Set<string>>();
  for (const { persons, day } of candidates) for (const id of persons) days.set(id, (days.get(id) ?? new Set()).add(day));
  const most = Math.max(1, ...[...days.values()].map((seen) => seen.size));
  const people = new Map<NodeId, Person>();
  const ids = [...days.keys()];
  for (let i = 0; i < ids.length; i += PAGE) {
    for (const [id, { attrs }] of await cmd.sys.vfs.getNodesByIds<PersonNodeAttrs>(cmd.access, ids.slice(i, i + PAGE))) {
      if (typeof attrs.name !== 'string' || isUnnamed(attrs)) continue;
      const weight = owners.length === 0 ? Math.sqrt(days.get(id)!.size / most) : owners.includes(id) ? 1 : OTHERS_WEIGHT;
      people.set(id, { name: attrs.name, weight, ...(typeof attrs.born === 'string' && !attrs.bornQualifier ? { born: attrs.born } : {}) });
    }
  }
  return people;
};

/** The titles of the albums the candidates lie in, by path. */
export const albumTitles = async (cmd: Command, candidates: Candidate[]): Promise<Map<string, string>> => {
  const albums = [...new Set(candidates.flatMap((item) => item.album ?? []))];
  const nodes = await nodesAt(cmd.sys.vfs, cmd.access, albums);
  return new Map([...nodes].flatMap(([path, { attrs }]) => typeof attrs.name === 'string' && attrs.name ? [[path, attrs.name] as const] : []));
};

/** The paths each label that `wanted` accepts is on, by its name. */
export const pathsLabelled = async (cmd: Command, wanted: (label: string) => boolean): Promise<Map<string, Set<string>>> => {
  const { vfs } = cmd.sys;
  const labels = (await vfs.children(cmd.access, TAGS_ROOT).catch(() => [])).map((entry) => entry.name).filter(wanted);
  return new Map(
    await Promise.all(labels.map(async (label) => {
      const links = await vfs.children(cmd.access, `${TAGS_ROOT}/${label}`, { follow: false }).catch(() => []);
      return [label, new Set(links.flatMap((link) => link.node.props.softlink ?? []))] as const;
    })),
  );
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
