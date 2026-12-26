/**
 * How a category's media are grouped: a pure plan, from the items and what is known of them to
 * the groups they fall into, in which every item is in exactly one group (`planCategory`). The
 * organizer reads the items and writes the groups; nothing here does any IO.
 *
 * Each item goes to the first that claims it: a seed (a folder a person named), a clutter lane, the
 * timeline, a period lane, an undated lane.
 *
 * On the timeline, the rules of `cluster.ts` cut parts and roll them up into events and trips. An
 * event is kept as a group of its own only when it is significant: a trip, away from home, twice
 * the shots of the category's usual day that year, days joined at home, a named place, a holiday
 * or a birthday, guests, or a person's edit. Everything else goes to its year's Everyday lane,
 * which splits into months, once and for good, above 400 items. A person's edits (`StagingEdit`) are
 * applied on every plan: cuts and joins as boundaries, dismissals as demotions, and assignments last
 * of all. Where two are about the same items, the later made holds: of cuts and joins, the last
 * about a boundary; a dismissal says nothing of what a later join covers or a later cut parted; and
 * an assignment lets go of the items a later join covers or a later dismissal names, and stays with
 * the group it was made about when some of its photos leave (`applyAssigns`). Cuts and joins are
 * placed by when the photos they name were taken, so that they last when those have left
 * (`boundariesOf`).
 *
 * The timeline falls into segments: runs of items no pause of more than two days breaks, joined
 * where they share a local day or a person joined across one. No rule looks across a segment's
 * edge, so a segment is planned the same alone as with the rest of the category, given each year's
 * usual day. That is what lets the organizer plan part of a category (`PlanContext.seedFolders`,
 * `dayShots`, `lanes`) and get the groups a plan of the whole would give.
 */
import type { GroupKind, SignificanceReason, StagingEdit } from '@archive/staging/api';
import { baselineOf, type Cluster, type ClusterItem, clusterMedia, compareItems, dayOf, mergeHomeDays, rollupClusters, shotsOf } from '@archive/staging/cluster';
import { type CastMember, holidayPair, occasionOf } from '@archive/staging/naming';
import { haversineMeters } from '@archive/staging/scoring';

type Geo = { lat: number; lng: number };

/** How far an item's capture time is known: to the day or finer, to a month, to a year, or not at all. */
export type Precision = 'instant' | 'month' | 'year' | 'none';

/** A staged medium as planning reads it: a `ClusterItem` with its file and folder. */
export type PlanItem = ClusterItem & {
  id: string;
  /** The file's name. */
  name: string;
  /** The folder it is in, by node id and path. */
  folderId: string;
  folder: string;
  mimetype: string;
  width?: number;
  height?: number;
  /** The wall clock it was taken at, as stored. */
  takenAt?: string;
  takenAtSource?: string;
  precision: Precision;
  faceCount?: number;
  /** The phone folder a Google Photos upload came from (its Takeout sidecar's `localFolder`). */
  localFolder?: string;
};

/** A folder holding items: its node id, path, name, depth below the category and title (a Takeout album's). */
export type PlanFolder = { id: string; path: string; name: string; depth: number; title?: string };

/** How a lane is named. */
type LaneLabel = { kind: 'loose' | 'clutter' | 'undated' | 'period'; period?: string; folder?: string; chunk?: number };

/** One group of a plan. */
export type PlannedGroup = {
  kind: GroupKind;
  /** A lane's or a seed's key, by which the organizer finds it again; none for events and trips. */
  key?: string;
  /** Its members, in time order (lanes: in their own order). */
  items: PlanItem[];
  shots: number;
  /** Events and trips: what was rolled up into them. */
  cluster?: Cluster;
  significance?: { reason: SignificanceReason; baseline: number };
  precision?: 'year' | 'month';
  folderId?: string;
  seed?: { source: 'takeout-album' | 'folder'; label: string };
  lane?: LaneLabel;
};

/** What planning knows beside the items, each read once by the organizer. */
export type PlanContext = {
  /** The live edits of the category, oldest first. */
  edits: StagingEdit[];
  /**
   * The capture instant (ms) of the files cuts and joins name, by id, for those not among the
   * items; absent, the one the edit was made with counts.
   */
  times?: ReadonlyMap<string, number>;
  /**
   * When each edit was made, as the id of its journal entry, which sorts with node ids by time: a cut
   * or a join makes nothing a group that holds only photos newer than it. One not here counts for all.
   */
  made?: ReadonlyMap<StagingEdit, string>;
  folders: ReadonlyMap<string, PlanFolder>;
  /** Home on a local day; none means nothing that day is away. */
  home?: (day: string) => Geo | undefined;
  /** Whether someone is a guest: not of the household, and rarely in the library's pictures. */
  isGuest?: (personId: string) => boolean;
  /** The people an occasion can be the birthday of, by person id. */
  cast?: (personId: string) => CastMember | undefined;
  /** Whether a run of items was at a named place that is not home: a location, or a point of interest. */
  atPlace?: (items: PlanItem[]) => boolean;
  /** The lanes split into months by an earlier run, by key (`loose:2014`): they stay split. */
  granularity?: Readonly<Record<string, 'year' | 'month'>>;
  /**
   * The folders that are seeds, decided beforehand from all their items; absent, they are counted
   * from the items. A plan of part of a category is given them, as it holds part of a folder.
   */
  seedFolders?: ReadonlySet<string>;
  /** The distinct shots of the photographed days the timeline items do not cover, by local day: each year's usual day counts them. */
  dayShots?: ReadonlyMap<string, number>;
  /**
   * Items known to go to an Everyday or a clutter lane, by id, without being planned on the
   * timeline or classified: the members a plan of part of a category leaves in their lanes.
   */
  lanes?: ReadonlyMap<string, 'loose' | 'clutter'>;
};

/** A run of timeline items no pause over `SEGMENT_GAP_MS` breaks, by its first and last instant (ms) and its local days. */
export type Segment = { start: number; end: number; days: string[] };

/**
 * A plan: its groups, the lanes now split into months, each year's usual day, the folders that are
 * seeds, and of the timeline items it planned, the shots of each of their days and their segments.
 */
export type Plan = {
  groups: PlannedGroup[];
  granularity: Record<string, 'year' | 'month'>;
  baselines: Record<string, number>;
  seeds: string[];
  dayShots: Record<string, number>;
  segments: Segment[];
};

const HOUR_MS = 60 * 60 * 1000;
/** Level 1: a pause this long always cuts; a move this far, confirmed, may. */
const GAP_MS = 4 * HOUR_MS;
/** A pause longer than this ends a segment of the timeline: no rule joins across it (stays join across two days at most). */
export const SEGMENT_GAP_MS = 48 * HOUR_MS;
const SPLIT_METERS = 2_000;
/** A lane switches to months above this many items, and a month is chunked above the next. */
const LANE_MONTHLY_ABOVE = 400;
const LANE_CHUNK = 1_000;
/** A folder needs this many items to be a seed. */
const SEED_MIN = 3;
/** A dismissal covers a group holding at least this share of members it names. */
const DISMISS_SHARE = 0.8;
/** An event is significant by size with this many times the shots of its year's usual day; by size, a merge or a place, with at least `FLOOR_SHOTS`. */
const BASELINE_MULT = 2;
const FLOOR_SHOTS = 4;
/** Home-day merge: a cottage is at least this far from home, and two days' places at most this far apart. */
const COTTAGE_METERS = 5_000;
const SAME_PLACE_METERS = 2_000;

/** Add `value` to the list `map` keeps under `key`, making the list on first use. */
const pushTo = <K, V>(map: Map<K, V[]>, key: K, value: V): void => {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
};

// ── clutter ─────────────────────────────────────────────────────────────────

const SCREENSHOT_NAME = /^(Screenshot|Screen Shot|Skärmavbild|Skärmbild)/i;
const SCREENSHOT_FOLDER = /screenshots?/i;
const SAVED_NAME = [/^IMG-\d{8}-WA\d+/, /^signal-\d{4}-/, /^FB_IMG_/, /^received_/];
const SAVED_FOLDER = /whatsapp|telegram|messenger|signal/i;
/** Phone screen sizes, portrait; a PNG or WebP of one of them, or landscape, with no camera is a screenshot. */
const SCREEN_SIZES = new Set(['750x1334', '768x1280', '1080x1920', '1080x2340', '1125x2436', '1170x2532', '1242x2688', '1440x3200']);

/** What an item's own attrs and path say clutter is. */
type ClutterInput = { name: string; mimetype: string; width?: number; height?: number; takenAtSource?: string; cameraPath?: string; folderNames: string[] };

/**
 * Whether an item is a screenshot or an image saved from a message, from its name, folders, type
 * and size alone; undefined for neither. Never stored.
 */
export const classifyItem = (input: ClutterInput): 'screenshot' | 'saved' | undefined => {
  if (SCREENSHOT_NAME.test(input.name) || input.folderNames.some((name) => SCREENSHOT_FOLDER.test(name))) return 'screenshot';
  const flat = input.mimetype === 'image/png' || input.mimetype === 'image/webp';
  if (flat && !input.cameraPath && input.takenAtSource !== 'gps' && input.width && input.height) {
    if (SCREEN_SIZES.has(`${input.width}x${input.height}`) || SCREEN_SIZES.has(`${input.height}x${input.width}`)) return 'screenshot';
  }
  if (SAVED_NAME.some((pattern) => pattern.test(input.name)) || input.folderNames.some((name) => SAVED_FOLDER.test(name))) return 'saved';
  return undefined;
};

// ── folders ─────────────────────────────────────────────────────────────────

const MACHINE_NAMES = [
  /^DCIM$/i,
  /^Camera$/i,
  /^\d{3}[A-Z_]+$/,
  /^\d{4}$/,
  /^\d{4}-\d{2}(-\d{2})?$/,
  /^(Photos from|Foton från|Bilder från) \d{4}$/i,
  /^Takeout$/i,
  /^Google (Photos|Foto)$/i,
  /^Archive$/i,
  /^Trash$/i,
  /^Locked Folder$/i,
  /^WhatsApp/i,
  /^Screenshots?$/i,
  /^Sent$/i,
  /^Download/i,
  /^upload-\d{4}-\d{2}-\d{2}/i,
  /^\d{8}[_ -]?\d{4,6}$/,
  /^\d{4}-\d{2}-\d{2}[ T_]\d{2}[.:-]?\d{2}/,
];

/** Whether a folder's name is one a camera, an export or an upload gave it, rather than a person. */
export const isMachineName = (name: string): boolean => MACHINE_NAMES.some((pattern) => pattern.test(name.trim()));

const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

/** File names as a person sorts them: `IMG_2` before `IMG_10`. */
export const naturalCompare = (a: string, b: string): number => collator.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0);

// ── lanes ───────────────────────────────────────────────────────────────────

/** The period a dated item's lane is for: its local year, or its month once that lane is split. */
const periodOf = (item: PlanItem, monthly: boolean): string => monthly ? dayOf(item).slice(0, 7) : dayOf(item).slice(0, 4);

/** An item's period lane value: `1987` or `1987-06`, from its wall clock. */
export const periodValue = (item: PlanItem): string => (item.takenAt ?? '').slice(0, item.precision === 'month' ? 7 : 4);

/**
 * Dated lane items (Everyday or clutter) as their lanes: a year's lane, or once it has held more
 * than 400 items (now or before, `granularity`), a lane per month, a month above 1,000 items
 * chunked at day boundaries.
 */
const datedLanes = (kind: 'loose' | 'clutter', items: PlanItem[], granularity: Record<string, 'year' | 'month'>): PlannedGroup[] => {
  const byYear = new Map<string, PlanItem[]>();
  for (const item of items.toSorted(compareItems)) {
    const year = dayOf(item).slice(0, 4);
    pushTo(byYear, year, item);
  }
  const groups: PlannedGroup[] = [];
  for (const [year, inYear] of byYear) {
    const yearKey = `${kind}:${year}`;
    if (inYear.length > LANE_MONTHLY_ABOVE) granularity[yearKey] = 'month';
    const monthly = granularity[yearKey] === 'month';
    const byPeriod = new Map<string, PlanItem[]>();
    for (const item of inYear) {
      const period = periodOf(item, monthly);
      pushTo(byPeriod, period, item);
    }
    for (const [period, inPeriod] of byPeriod) {
      chunkByDay(inPeriod).forEach((chunk, i) => {
        groups.push(laneGroup(kind, `${kind}:${period}${i > 0 ? `#${i + 1}` : ''}`, chunk, { kind, period, chunk: i + 1 }));
      });
    }
  }
  return groups;
};

/** Items in time order cut into chunks of at most `LANE_CHUNK`, never inside a local day (a day bigger than that is a chunk alone). */
const chunkByDay = (items: PlanItem[]): PlanItem[][] => {
  if (items.length <= LANE_CHUNK) return [items];
  const perDay = new Map<string, number>();
  for (const item of items) perDay.set(dayOf(item), (perDay.get(dayOf(item)) ?? 0) + 1);
  const chunks: PlanItem[][] = [[]];
  let day = '';
  for (const item of items) {
    const current = chunks[chunks.length - 1];
    if (dayOf(item) !== day && current.length > 0 && current.length + perDay.get(dayOf(item))! > LANE_CHUNK) chunks.push([]);
    day = dayOf(item);
    chunks[chunks.length - 1].push(item);
  }
  return chunks;
};

/** Items with no instant to place them at as lanes keyed per folder (and period value), in file-name order, chunked. */
const folderLanes = (
  kind: 'undated' | 'period',
  items: PlanItem[],
  folders: ReadonlyMap<string, PlanFolder>,
): PlannedGroup[] => {
  const byKey = new Map<string, PlanItem[]>();
  for (const item of items) {
    const key = kind === 'undated' ? `undated:${item.folderId}` : `period:${periodValue(item)}:${item.folderId}`;
    pushTo(byKey, key, item);
  }
  const groups: PlannedGroup[] = [];
  for (const [key, inKey] of byKey) {
    const sorted = inKey.toSorted((a, b) => naturalCompare(a.name, b.name));
    const folder = folders.get(sorted[0].folderId)?.name ?? sorted[0].folder.split('/').pop() ?? '';
    for (let i = 0; i * LANE_CHUNK < sorted.length; i++) {
      const chunk = sorted.slice(i * LANE_CHUNK, (i + 1) * LANE_CHUNK);
      const group = laneGroup(kind === 'undated' ? 'undated' : 'loose', `${key}${i > 0 ? `#${i + 1}` : ''}`, chunk, {
        kind,
        folder,
        chunk: i + 1,
        ...(kind === 'period' ? { period: periodValue(sorted[0]) } : {}),
      });
      group.folderId = sorted[0].folderId;
      if (kind === 'period') group.precision = sorted[0].precision === 'month' ? 'month' : 'year';
      groups.push(group);
    }
  }
  return groups;
};

const laneGroup = (kind: GroupKind, key: string, items: PlanItem[], lane: LaneLabel): PlannedGroup => ({
  kind,
  key,
  items,
  shots: shotsOf(items.filter((item) => item.precision === 'instant').toSorted(compareItems)),
  lane,
});

// ── edits ───────────────────────────────────────────────────────────────────

/** The live edits taken apart by what they do, each with its place in the order they were made (`at`). */
type EditSets = {
  boundaries: { at: number; edit: Extract<StagingEdit, { op: 'cut' | 'join' }> }[];
  dismissals: Dismissal[];
  assigns: Assign[];
};

/** An assignment: its items, and the photos whose group they go to (`groupOfAnchors`). */
type Assign = { at: number; items: string[]; anchors: string[] };

type Dismissal = { at: number; members: Set<string> };

const editSets = (edits: StagingEdit[]): EditSets => {
  const sets: EditSets = { boundaries: [], dismissals: [], assigns: [] };
  edits.forEach((edit, at) => {
    if (edit.op === 'cut' || edit.op === 'join') sets.boundaries.push({ at, edit });
    else if (edit.op === 'dismiss') sets.dismissals.push({ at, members: new Set(edit.members) });
    else sets.assigns.push({ at, items: edit.items, anchors: [edit.with, ...edit.others ?? []] });
  });
  return sets;
};

/** Whether the edit at `at` was made before the one `latest` keeps for `key`, if it keeps one. */
const overruled = <K>(at: number, latest: ReadonlyMap<K, number>, key: K): boolean => (latest.get(key) ?? -1) > at;

/** Those of `ids` that the last of `assigns` about them put with photos mostly not among `ids`. */
const takenOut = (ids: ReadonlySet<string>, assigns: Assign[]): Set<string> => {
  const out = new Set<string>();
  for (const { items, anchors } of assigns) {
    const own = items.filter((id) => ids.has(id));
    if (own.length === 0) continue;
    const elsewhere = anchors.filter((id) => ids.has(id)).length * 2 <= anchors.length;
    for (const id of own) {
      if (elsewhere) out.add(id);
      else out.delete(id);
    }
  }
  return out;
};

/**
 * Whether a person said `members` are not a group: at least 80% of them in one dismissal, where one
 * a join made after it covers (`joinedAt`, the last join over each item) is not in it. Photos the
 * dismissal does not name because an assignment had taken them elsewhere, or has since, are not
 * counted, whatever became of the assignment later: what was left was the group it was about. That
 * takes photos it names that were there, not ones it names as part of the group they were moved into.
 */
const dismissed = (members: PlanItem[], dismissals: Dismissal[], assigns: Assign[], joinedAt: ReadonlyMap<string, number> = new Map()): boolean => {
  const ids = new Set(members.map((item) => item.id));
  let now: Set<string> | undefined;
  return dismissals.some(({ at, members: named }) => {
    const covered = members.filter((item) => named.has(item.id) && !overruled(at, joinedAt, item.id)).length;
    if (covered === 0) return false;
    if (covered >= DISMISS_SHARE * members.length) return true;
    const then = takenOut(ids, assigns.filter((assign) => assign.at < at));
    const there = members.filter(({ id }) => named.has(id) && !then.has(id) && !overruled(at, joinedAt, id)).length;
    if (there === 0) return false;
    const since = now ??= takenOut(ids, assigns);
    const away = members.filter(({ id }) => !named.has(id) && !overruled(at, joinedAt, id) && (since.has(id) || then.has(id))).length;
    return there >= DISMISS_SHARE * (members.length - away);
  });
};

/** When an edit was made that does not say: after every item. */
const ALWAYS = '\uffff';

/** A place on the timeline, in `compareItems` order: an instant, and the id of the file that was or is there. */
type Mark = { path: string; id: string; timeMs: number };

/** What lies on one side of a cut: its first and last file. */
type Side = { first: Mark; last: Mark };

/** A cut by a person, just before or just after `at`; `before` and `after` are the sides recorded with it. */
type Cut = { made: string; order: number; at: Mark; side: 'before' | 'after'; recorded: boolean; before?: Side; after?: Side; run?: 'before' | 'after' };

/** When a piece was last cut (`made`), and the place among the edits of the last cut that made it; -1 for a bounded join, whose outside is what the person left behind. */
type Piece = { made: string; parted: number };

/** What a person's cuts and joins say of the boundaries of a timeline, each boundary by the index of the item after it. */
type Boundaries = {
  /** Always cut, within a segment. */
  cut: Set<number>;
  /** Never cut. */
  keep: Set<number>;
  /** Every boundary a join covers, cut again since or not. */
  joined: Set<number>;
  /** `cut` (across a pause that ends a segment too) and `keep` by the id of the item before the boundary. */
  cutAfter: Set<string>;
  keepAfter: Set<string>;
  /**
   * The items a piece a person cut begins with, and those one ends with, each with when it was last
   * cut (`PlanContext.made`): a group that does, and holds an older item, is the person's.
   */
  opens: Map<string, Piece>;
  closes: Map<string, Piece>;
  /** The last join over each item one covers, by its place among the edits. */
  joinedAt: Map<string, number>;
  /** The last join over each item one lifted out of its group (`bounded`). */
  liftedAt: Map<string, number>;
  /** Those joined that are older than their join: what a person joined. */
  ownJoined: Set<string>;
};

/**
 * The boundaries of `sorted` under the cuts and joins `edits`, oldest first. An edit is placed by
 * when its files were taken, so it holds with any of them gone: a file among the items is where it
 * is, another where `times` or the edit has it, and an edit that names one known to neither says
 * nothing.
 *
 * What an edit says of an item depends only on the items no more than `SEGMENT_GAP_MS` or a join
 * away, so a plan of whole segments and whole joins finds what a plan of the category would.
 */
const boundariesOf = (sorted: PlanItem[], edits: EditSets['boundaries'], ctx: Pick<PlanContext, 'times' | 'made'>): Boundaries => {
  const position = new Map(sorted.map((item, i) => [item.id, i]));
  // Every run joined, by which what a cut reaches is told whatever part is planned; and those that still hold.
  const joins: Side[] = [];
  const live: Side[] = [];
  const [joinedAt, liftedAt, ownJoined] = [new Map<string, number>(), new Map<string, number>(), new Set<string>()];
  let cuts: Cut[] = [];
  const madeOf = (edit: StagingEdit): string => ctx.made?.get(edit) ?? ALWAYS;
  /** The number of items before `mark`, or up to and with it. */
  const indexOf = (mark: Mark, withIt: boolean): number => {
    let [lo, hi] = [0, sorted.length];
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      const order = compareItems(sorted[mid], mark);
      if (order < 0 || (withIt && order === 0)) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  const covers = (join: Side, mark: Mark): boolean => compareItems(join.first, mark) <= 0 && compareItems(mark, join.last) <= 0;
  for (const { at: order, edit } of edits) {
    const markOf = (id: string): Mark | undefined => {
      const at = position.get(id);
      const timeMs = at !== undefined ? sorted[at].timeMs : ctx.times?.get(id) ?? Date.parse(edit.times?.[id] ?? '');
      return Number.isFinite(timeMs) ? { path: '', id, timeMs } : undefined;
    };
    const sideOf = (ids: [string, string] | undefined): Side | undefined => {
      const [first, last] = [ids && markOf(ids[0]), ids && markOf(ids[1])];
      return first && last && { first, last };
    };
    const [before, after] = [sideOf(edit.sides?.before), sideOf(edit.sides?.after)];
    const recorded = edit.sides !== undefined;
    if (edit.op === 'cut') {
      const at = markOf(edit.after);
      if (at) cuts.push({ made: madeOf(edit), order, at, side: 'after', recorded, before, after });
      continue;
    }
    const ends = [markOf(edit.first), markOf(edit.last)];
    if (!ends[0] || !ends[1]) continue;
    const [first, last] = (ends as Mark[]).sort(compareItems);
    const run = { first, last };
    // The latest edit about a boundary holds: a cut this run covers is over.
    cuts = cuts.filter((cut) => !covers(run, cut.at) || compareItems(cut.at, cut.side === 'after' ? last : first) === 0);
    const made = madeOf(edit);
    joins.push(run);
    // With none of the photos it was made about left, it says nothing of those that came since.
    const inRun = sorted.slice(indexOf(first, false), indexOf(last, true));
    const own = inRun.filter((item) => item.id < made);
    if (own.length > 0) {
      live.push(run);
      for (const item of inRun) joinedAt.set(item.id, order);
      if (edit.bounded) { for (const item of inRun) liftedAt.set(item.id, order); }
      for (const item of own) ownJoined.add(item.id);
    }
    if (edit.bounded) {
      cuts.push({ made, order: -1, at: first, side: 'before', recorded, before, after: run, run: 'after' }, {
        made,
        order: -1,
        at: last,
        side: 'after',
        recorded,
        before: run,
        after,
        run: 'before',
      });
    }
  }

  const near = (a: Mark | PlanItem, b: Mark): boolean => Math.abs(a.timeMs - b.timeMs) <= SEGMENT_GAP_MS || joins.some((join) => covers(join, a as Mark) && covers(join, b));

  const mark = (marks: Map<string, Piece>, item: PlanItem, made: string, parted: number): void => {
    const was = marks.get(item.id);
    marks.set(item.id, { made: was && was.made > made ? was.made : made, parted: Math.max(was?.parted ?? -1, parted) });
  };

  const out: Boundaries = {
    cut: new Set(),
    keep: new Set(),
    joined: new Set(),
    cutAfter: new Set(),
    keepAfter: new Set(),
    opens: new Map(),
    closes: new Map(),
    joinedAt,
    liftedAt,
    ownJoined,
  };
  for (const join of live) for (let i = indexOf(join.first, false) + 1; i < indexOf(join.last, true); i++) out.joined.add(i);
  for (const i of out.joined) out.keep.add(i);
  for (const { made, order, at, side, recorded, before, after, run } of cuts) {
    const i = indexOf(at, side === 'after');
    const [left, right] = [sorted.at(i - 1), sorted.at(i)];
    const inside = i > 0 && i < sorted.length;
    // Across a pause that ends a segment there is a boundary already.
    const within = inside && (out.joined.has(i) || right!.timeMs - left!.timeMs <= SEGMENT_GAP_MS);
    if (within) out.cut.add(i);
    if (inside) {
      out.cutAfter.add(left!.id);
      out.keep.delete(i);
    }
    // The pieces either side are the person's, as long as the cut was not at such a pause, and what
    // it did not cut (`before`, `after`) is not. An edit that does not say what it cut counts for
    // the items next to it.
    if (recorded) {
      const between = before !== undefined && after !== undefined && near(before.last, after.first);
      if (i > 0 && before && (between || run === 'before') && compareItems(left!, before.first) >= 0 && near(left!, at)) mark(out.closes, left!, made, order);
      if (i < sorted.length && after && (between || run === 'after') && compareItems(right!, after.last) <= 0 && near(right!, at)) mark(out.opens, right!, made, order);
    } else if (position.has(at.id)) {
      if (within) mark(out.closes, left!, made, order);
      if (within) mark(out.opens, right!, made, order);
    } else {
      if (i > 0 && near(left!, at)) mark(out.closes, left!, made, order);
      if (i < sorted.length && near(right!, at)) mark(out.opens, right!, made, order);
    }
  }
  for (const i of out.keep) out.keepAfter.add(sorted[i - 1].id);
  return out;
};

// ── the timeline ────────────────────────────────────────────────────────────

/** The local day's distinct shots of each day of `items` (in time order). */
export const dayShotsOf = (items: PlanItem[]): Map<string, number> => {
  const byDay = new Map<string, PlanItem[]>();
  for (const item of items) pushTo(byDay, dayOf(item), item);
  return new Map([...byDay].map(([day, inDay]) => [day, shotsOf(inDay)]));
};

/** The local days of a cluster, in order. */
const daysOf = (cluster: Cluster): string[] => [...new Set(cluster.items.map(dayOf))].sort();

/** The centroid of a cluster that was at one place, else undefined. */
const placeOf = (cluster: Cluster): Geo | undefined => cluster.centroid && (cluster.scores.location ?? 0) >= 0.3 ? cluster.centroid : undefined;

/**
 * The segments of the timeline items `sorted` (in `compareItems` order): runs no pause over
 * `SEGMENT_GAP_MS` breaks, and none inside a run a person joined (`joined`, by index), cut again
 * since or not, each joined with every segment between it and another sharing a local day.
 */
const segmentsOf = (sorted: PlanItem[], joined: ReadonlySet<number>): Segment[] => {
  const merged: { from: number; to: number; days: Set<string> }[] = [];
  const seen = new Map<string, number>();
  let from = 0;
  for (let i = 1; i <= sorted.length; i++) {
    if (i < sorted.length && (joined.has(i) || sorted[i].timeMs - sorted[i - 1].timeMs <= SEGMENT_GAP_MS)) continue;
    const days = new Set(sorted.slice(from, i).map(dayOf));
    let at = merged.length;
    for (const day of days) at = Math.min(at, seen.get(day) ?? at);
    if (at < merged.length) {
      const head = merged[at];
      for (const later of merged.splice(at + 1)) for (const day of later.days) head.days.add(day);
      head.to = i - 1;
      for (const day of days) head.days.add(day);
      for (const day of head.days) seen.set(day, at);
    } else {
      merged.push({ from, to: i - 1, days });
      for (const day of days) seen.set(day, merged.length - 1);
    }
    from = i;
  }
  return merged.map((segment) => ({ start: sorted[segment.from].timeMs, end: sorted[segment.to].timeMs, days: [...segment.days].sort() }));
};

/**
 * Plan the timeline: parts, rolled up into events and trips, days at home joined where they share
 * something; each kept when significant against its year's usual day (counted over these items'
 * days and the others `ctx.dayShots` gives), else its items left for the Everyday lanes. Also
 * answers each year's usual day, the shots of these items' days, their segments, and the last join
 * over each item a join covers, and over each one lifted out of its group.
 */
const planTimeline = (
  items: PlanItem[],
  ctx: PlanContext,
  edits: EditSets,
): {
  kept: PlannedGroup[];
  loose: PlanItem[];
  baselines: Record<string, number>;
  dayShots: Map<string, number>;
  segments: Segment[];
  joinedAt: Map<string, number>;
  liftedAt: Map<string, number>;
} => {
  const sorted = items.toSorted(compareItems);
  const { cut, cutAfter, keep, keepAfter, joined, opens, closes, joinedAt, liftedAt, ownJoined } = boundariesOf(sorted, edits.boundaries, ctx);

  const dayShots = dayShotsOf(sorted);
  const byYear = new Map<string, number[]>();
  for (const [day, shots] of ctx.dayShots ?? []) if (!dayShots.has(day)) pushTo(byYear, day.slice(0, 4), shots);
  for (const [day, shots] of dayShots) pushTo(byYear, day.slice(0, 4), shots);
  const baselines: Record<string, number> = {};
  for (const [year, shots] of byYear) baselines[year] = baselineOf(shots);

  const isGuest = ctx.isGuest ?? (() => false);
  const guestsIn = (cluster: Cluster): Set<string> => new Set(cluster.items.flatMap((item) => item.persons ?? []).filter(isGuest));
  const cast = (cluster: Cluster): CastMember[] => [...new Set(cluster.items.flatMap((item) => item.persons ?? []))].flatMap((id) => ctx.cast?.(id) ?? []);

  /** Why a cluster is a group of its own, by the first rule that holds; the rules that need a person's edit or a merge left to the caller. */
  const ownReason = (cluster: Cluster): SignificanceReason | undefined => {
    const shots = shotsOf(cluster.items);
    const baseline = baselines[dayOf(cluster.items[0]).slice(0, 4)] ?? 1;
    if (cluster.kind === 'trip') return 'trip';
    if (cluster.away === true && shots >= 3) return 'away';
    if (shots >= Math.max(FLOOR_SHOTS, BASELINE_MULT * baseline)) return 'size';
    if (cluster.merged && shots >= FLOOR_SHOTS) return 'merged';
    if (shots >= FLOOR_SHOTS && ctx.atPlace?.(cluster.items as PlanItem[])) return 'place';
    if (shots >= 3 && occasionOf(daysOf(cluster), cast(cluster)) !== undefined) return 'occasion';
    const guests = guestsIn(cluster);
    if (guests.size > 0 && cluster.items.filter((item) => (item.persons ?? []).some((p) => guests.has(p))).length >= 3) return 'guests';
    return undefined;
  };

  const home = ctx.home ?? (() => undefined);
  const parts = clusterMedia(sorted, { gapMs: GAP_MS, splitMeters: SPLIT_METERS, adaptive: true, cut, keep });
  const rolled = rollupClusters(parts, { home, splitMeters: SPLIT_METERS, cutAfter, keepAfter });
  const evidence = (a: Cluster, b: Cluster): boolean => {
    const ga = guestsIn(a);
    if ([...guestsIn(b)].some((p) => ga.has(p))) return true;
    const [pa, pb] = [placeOf(a), placeOf(b)];
    const homeAt = home(dayOf(a.items[0]));
    if (pa && pb && homeAt && haversineMeters(pa.lat, pa.lng, pb.lat, pb.lng) <= SAME_PLACE_METERS) {
      if (haversineMeters(pa.lat, pa.lng, homeAt.lat, homeAt.lng) >= COTTAGE_METERS && haversineMeters(pb.lat, pb.lng, homeAt.lat, homeAt.lng) >= COTTAGE_METERS) return true;
    }
    if (holidayPair(dayOf(a.items[a.items.length - 1]), dayOf(b.items[0]))) return true;
    const apart = pa && pb ? haversineMeters(pa.lat, pa.lng, pb.lat, pb.lng) > SAME_PLACE_METERS : false;
    return !apart && ownReason(a) !== undefined && ownReason(b) !== undefined;
  };
  const clusters = mergeHomeDays(rolled, { evidence, cutAfter });

  const kept: PlannedGroup[] = [];
  const loose: PlanItem[] = [];
  for (const cluster of clusters) {
    const members = cluster.items as PlanItem[];
    const marks = [opens.get(members[0].id), closes.get(members[members.length - 1].id)].flatMap((mark) => mark ?? []);
    const edited = marks.some(({ made }) => members.some((item) => item.id < made)) || members.some((item) => ownJoined.has(item.id));
    const reason = ownReason(cluster) ?? (edited ? 'edited' : undefined);
    const parted = Math.max(-1, ...marks.map((mark) => mark.parted));
    if (!reason || dismissed(members, edits.dismissals.filter(({ at }) => at > parted), edits.assigns, joinedAt)) {
      loose.push(...members);
      continue;
    }
    kept.push({
      kind: cluster.kind === 'trip' ? 'trip' : 'event',
      items: members,
      shots: shotsOf(members),
      cluster,
      significance: { reason, baseline: baselines[dayOf(members[0]).slice(0, 4)] ?? 1 },
    });
  }
  return { kept, loose, baselines, dayShots, segments: segmentsOf(sorted, joined), joinedAt, liftedAt };
};

// ── the plan ────────────────────────────────────────────────────────────────

/** The folders an item lies in below the category, outermost first, by name. */
const folderNamesOf = (item: PlanItem, folders: ReadonlyMap<string, PlanFolder>): string[] => {
  const folder = folders.get(item.folderId);
  if (!folder) return [];
  const segments = folder.path.split('/');
  return segments.slice(segments.length - folder.depth);
};

/**
 * The seeds of `items`: each folder below a batch (two or more levels under the category), or
 * titled by an import, holding at least three items, whose name a person gave it. A seed a person
 * dismissed is none, whatever was made of its items since: those are groups of the timeline.
 */
const findSeeds = (items: PlanItem[], ctx: PlanContext, edits: EditSets): Map<string, PlanItem[]> => {
  const byFolder = new Map<string, PlanItem[]>();
  for (const item of items) pushTo(byFolder, item.folderId, item);
  const seeds = new Map<string, PlanItem[]>();
  for (const [folderId, inFolder] of byFolder) {
    const seed = ctx.seedFolders ? ctx.seedFolders.has(folderId) : isSeed(ctx.folders.get(folderId), inFolder, edits);
    if (seed) seeds.set(folderId, inFolder);
  }
  return seeds;
};

/** Whether a folder's name may make it a seed: an import titled it, or it lies below a batch and a person named it. */
export const isNameable = (folder: PlanFolder): boolean => folder.title !== undefined || (folder.depth >= 2 && !isMachineName(folder.name));

/** Whether `folder`, holding the items `inFolder` (all of them a plan has), is a seed (`findSeeds`). */
const isSeed = (folder: PlanFolder | undefined, inFolder: PlanItem[], { dismissals, assigns }: EditSets): boolean =>
  folder !== undefined && inFolder.length >= SEED_MIN && isNameable(folder) && !dismissed(inFolder, dismissals, assigns);

/** Whether `folder`, holding the items `inFolder` (all of them a plan has), is a seed under the live edits `edits`. */
export const isSeedFolder = (folder: PlanFolder, inFolder: PlanItem[], edits: StagingEdit[]): boolean => isSeed(folder, inFolder, editSets(edits));

/**
 * Which part of a plan an item (not in a seed) falls to: a clutter lane, the timeline, a period
 * lane, or an undated lane. Depends on the item and its folders alone.
 */
export const classOf = (item: PlanItem, ctx: Pick<PlanContext, 'folders'>): 'clutter' | 'timeline' | 'period' | 'undated' => {
  // The phone folder a Takeout names counts as one of the item's folders: `WhatsApp Images`.
  const folderNames = [...folderNamesOf(item, ctx.folders), ...(item.localFolder ? [item.localFolder] : [])];
  if (classifyItem({ ...item, cameraPath: item.camera, folderNames })) return 'clutter';
  if (item.precision === 'none') return 'undated';
  if (item.precision !== 'instant') return 'period';
  return 'timeline';
};

/**
 * The plan of one category: every item in exactly one group. `items` are the category's indexed
 * media but those a pinned group holds; or, planning part of a category, every item of the parts
 * planned (whole segments of the timeline, whole seed folders, whole lanes), with the seeds, the
 * other days' shots and the lanes' members left as they are given in `ctx`.
 */
export const planCategory = (items: PlanItem[], ctx: PlanContext): Plan => {
  const granularity: Record<string, 'year' | 'month'> = { ...ctx.granularity };
  const edits = editSets(ctx.edits);
  const groups: PlannedGroup[] = [];

  const seeds = findSeeds(items, ctx, edits);
  for (const [folderId, members] of seeds) {
    const folder = ctx.folders.get(folderId)!;
    // Those with an instant in time order, then the others by name: an order whatever the items came in.
    const dated = members.filter((item) => item.precision === 'instant').sort(compareItems);
    const sorted = [...dated, ...members.filter((item) => item.precision !== 'instant').sort((a, b) => naturalCompare(a.name, b.name) || a.id.localeCompare(b.id))];
    groups.push({
      kind: 'seed',
      key: `seed:${folderId}`,
      items: sorted,
      shots: shotsOf(sorted.filter((item) => item.precision === 'instant')),
      folderId,
      seed: { source: folder.title !== undefined ? 'takeout-album' : 'folder', label: folder.title ?? folder.name },
      significance: { reason: 'seed', baseline: 1 },
    });
  }
  const seeded = new Set([...seeds.values()].flat().map((item) => item.id));

  const parts = { clutter: [] as PlanItem[], timeline: [] as PlanItem[], period: [] as PlanItem[], undated: [] as PlanItem[] };
  const known: PlanItem[] = [];
  for (const item of items) {
    if (seeded.has(item.id)) continue;
    const lane = ctx.lanes?.get(item.id);
    if (lane === 'loose') known.push(item);
    else if (lane === 'clutter') parts.clutter.push(item);
    else parts[classOf(item, ctx)].push(item);
  }
  const { clutter, timeline, period, undated } = parts;

  const planned = planTimeline(timeline, ctx, edits);
  const { baselines, segments } = planned;
  groups.push(...planned.kept, ...datedLanes('loose', [...planned.loose, ...known], granularity));
  const [datedClutter, undatedClutter] = [clutter.filter((item) => item.precision !== 'none'), clutter.filter((item) => item.precision === 'none')];
  groups.push(...datedLanes('clutter', datedClutter, granularity));
  if (undatedClutter.length > 0) {
    groups.push(laneGroup('clutter', 'clutter:undated', undatedClutter.toSorted((a, b) => naturalCompare(a.name, b.name)), { kind: 'clutter' }));
  }
  groups.push(...folderLanes('period', period, ctx.folders), ...folderLanes('undated', undated, ctx.folders));

  applyAssigns(groups, edits, planned);
  return {
    groups: groups.filter((group) => group.items.length > 0),
    granularity,
    baselines,
    seeds: [...seeds.keys()],
    dayShots: Object.fromEntries(planned.dayShots),
    segments,
  };
};

/**
 * Which group photos put with `anchors` go to, `groupOf` telling the one each is in: that of the
 * first whose group holds more than a third of those in any, so that a group split stays with its
 * first part and one photo gone to another day or folder is not followed; else the one with most.
 */
export const groupOfAnchors = <G>(anchors: string[], groupOf: (id: string) => G | undefined): G | undefined => {
  const counts = new Map<G, number>();
  let total = 0;
  for (const id of anchors) {
    const group = groupOf(id);
    if (group === undefined) continue;
    counts.set(group, (counts.get(group) ?? 0) + 1);
    total++;
  }
  const found = [...counts];
  return (found.find(([, count]) => count * 3 > total) ?? found.sort(([, a], [, b]) => b - a)[0])?.[0];
};

/**
 * Move the items each assignment names into the group they were put in, oldest assignment first:
 * the one its anchors are in (`groupOfAnchors`). An anchor does not count when it is filed or
 * discarded, or held by a group a person pinned, or when a later new group (`liftedAt`) or
 * dismissal took it; with none left the assignment does nothing. It lets go of an item that a join
 * (`joinedAt`) or a dismissal made after it is about.
 */
const applyAssigns = (groups: PlannedGroup[], { assigns, dismissals }: EditSets, { joinedAt, liftedAt }: Pick<Boundaries, 'joinedAt' | 'liftedAt'>): void => {
  if (assigns.length === 0) return;
  const dismissedAt = new Map<string, number>();
  for (const { at, members } of dismissals) for (const id of members) dismissedAt.set(id, at);
  const holder = new Map<string, PlannedGroup>();
  for (const group of groups) for (const item of group.items) holder.set(item.id, group);
  for (const assign of assigns) {
    const into = groupOfAnchors(assign.anchors, (id) => overruled(assign.at, liftedAt, id) || overruled(assign.at, dismissedAt, id) ? undefined : holder.get(id));
    if (!into) continue;
    for (const id of assign.items) {
      if (overruled(assign.at, joinedAt, id) || overruled(assign.at, dismissedAt, id)) continue;
      const from = holder.get(id);
      if (!from || from === into) continue;
      const index = from.items.findIndex((item) => item.id === id);
      const [item] = from.items.splice(index, 1);
      into.items.push(item);
      holder.set(id, into);
    }
  }
  for (const group of groups) {
    if (group.kind === 'event' || group.kind === 'trip' || group.kind === 'loose' || group.kind === 'clutter') {
      const dated = group.items.every((item) => item.precision !== 'none');
      if (dated) group.items.sort(compareItems);
    }
    group.shots = shotsOf(group.items.filter((item) => item.precision === 'instant').toSorted(compareItems));
  }
};
