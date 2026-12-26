/**
 * The plan of a category, pure: clutter, machine names, seeds, period and undated lanes,
 * significance, Everyday lanes by year and month, a person's edits, and that every item ends in
 * exactly one group. Fast tier: no VFS.
 */
import type { StagingEdit } from '@archive/staging/api';
import { assert, assertEquals } from '@std/assert';
import { classifyItem, isMachineName, planCategory, type PlanContext, type PlanFolder, type PlanItem, type PlannedGroup } from '../../lib/staging/strategy.ts';

const HOUR = 60 * 60 * 1000;
const MIN = 60 * 1000;
const STHLM = { lat: 59.33, lng: 18.06 };
const GBG = { lat: 57.7, lng: 11.97 };

const folders = new Map<string, PlanFolder>([
  ['batch', { id: 'batch', path: '/c/upload-2026-10-01', name: 'upload-2026-10-01', depth: 1 }],
  ['lake', { id: 'lake', path: '/c/upload-2026-10-01/Lake weekend', name: 'Lake weekend', depth: 2 }],
  ['dcim', { id: 'dcim', path: '/c/upload-2026-10-01/DCIM', name: 'DCIM', depth: 2 }],
  ['album', { id: 'album', path: '/c/Takeout', name: 'Takeout', depth: 1, title: 'Summer at the cottage' }],
  ['box', { id: 'box', path: '/c/box-3', name: 'box-3', depth: 1 }],
]);

let serial = 0;
/** A dated photo at `at` (ISO, UTC), in the batch folder unless said otherwise. */
const photo = (at: string, over: Partial<PlanItem> = {}): PlanItem => {
  const id = over.id ?? `i${String(serial++).padStart(5, '0')}`;
  const folder = folders.get(over.folderId ?? 'batch')!;
  return {
    id,
    path: `${folder.path}/${id}.jpg`,
    name: `${id}.jpg`,
    folderId: folder.id,
    folder: folder.path,
    mimetype: 'image/jpeg',
    timeMs: Date.parse(at),
    day: at.slice(0, 10),
    takenAt: at.replace('Z', ''),
    precision: 'instant',
    ...over,
  };
};

/** `n` photos `everyMin` minutes apart from `start`. */
const run = (start: string, n: number, everyMin = 5, over: Partial<PlanItem> = {}): PlanItem[] =>
  Array.from({ length: n }, (_, i) => photo(new Date(Date.parse(start) + i * everyMin * MIN).toISOString(), over));

const ctx = (over: Partial<PlanContext> = {}): PlanContext => ({ edits: [], folders, home: () => STHLM, ...over });

/** Every item of `items` is in exactly one group. */
const assertPartition = (items: PlanItem[], groups: PlannedGroup[]) => {
  const seen = new Map<string, number>();
  for (const group of groups) for (const item of group.items) seen.set(item.id, (seen.get(item.id) ?? 0) + 1);
  assertEquals(seen.size, items.length, 'every item is in a group');
  assert([...seen.values()].every((count) => count === 1), 'no item is in two groups');
};

const kinds = (groups: PlannedGroup[]) => groups.map((group) => group.kind).sort();

Deno.test('clutter: screenshots and saved images by name, folder and screen size', () => {
  const base = { mimetype: 'image/jpeg', folderNames: [] as string[] };
  assertEquals(classifyItem({ ...base, name: 'Screenshot_20190601-101500.png' }), 'screenshot');
  assertEquals(classifyItem({ ...base, name: 'Skärmavbild 2019-06-01 kl. 10.15.00.png' }), 'screenshot');
  assertEquals(classifyItem({ ...base, name: 'IMG_0001.jpg', folderNames: ['Screenshots'] }), 'screenshot');
  assertEquals(classifyItem({ ...base, name: 'IMG-20190601-WA0003.jpg' }), 'saved');
  assertEquals(classifyItem({ ...base, name: 'FB_IMG_1559375700000.jpg' }), 'saved');
  assertEquals(classifyItem({ ...base, name: 'received_10157.jpeg' }), 'saved');
  assertEquals(classifyItem({ ...base, name: 'IMG_0001.jpg', folderNames: ['WhatsApp Images'] }), 'saved');
  const png = { name: 'image.png', mimetype: 'image/png', width: 1080, height: 1920, folderNames: [] };
  assertEquals(classifyItem(png), 'screenshot');
  assertEquals(classifyItem({ ...png, width: 1920, height: 1080 }), 'screenshot');
  // A camera, a GPS fix, a JPEG or another size: a photograph.
  assertEquals(classifyItem({ ...png, cameraPath: '/archive/cameras/phone' }), undefined);
  assertEquals(classifyItem({ ...png, takenAtSource: 'gps' }), undefined);
  assertEquals(classifyItem({ ...png, mimetype: 'image/jpeg' }), undefined);
  assertEquals(classifyItem({ ...png, width: 1000 }), undefined);
  assertEquals(classifyItem({ ...base, name: 'IMG_0001.jpg' }), undefined);
});

Deno.test('machine names are what cameras, exports and uploads call folders', () => {
  for (
    const name of [
      'DCIM',
      '100CANON',
      '101_FUJI',
      '2019',
      '2019-06',
      '2019-06-01',
      'Photos from 2019',
      'Takeout',
      'Google Photos',
      'upload-2026-10-01',
      'WhatsApp Images',
      'Screenshots',
    ]
  ) {
    assertEquals(isMachineName(name), true, name);
  }
  for (const name of ['Lake weekend', "Grandmother's 80th", 'Box 3']) assertEquals(isMachineName(name), false, name);
});

Deno.test('seeds: a named folder below a batch, or one an import titled; not a batch, not a machine name, not dismissed', () => {
  const lake = run('2019-06-14T10:00:00Z', 3, 5, { folderId: 'lake' });
  const dcim = run('2019-06-20T10:00:00Z', 3, 5, { folderId: 'dcim' });
  const titled = run('2019-07-01T10:00:00Z', 3, 5, { folderId: 'album' });
  const loose = run('2019-08-01T10:00:00Z', 3, 5);
  const items = [...lake, ...dcim, ...titled, ...loose];
  const plan = planCategory(items, ctx());
  const seeds = plan.groups.filter((group) => group.kind === 'seed');
  assertEquals(seeds.map((seed) => seed.seed), [{ source: 'folder', label: 'Lake weekend' }, { source: 'takeout-album', label: 'Summer at the cottage' }]);
  assertEquals(seeds[0].key, 'seed:lake');
  assertPartition(items, plan.groups);
  // Dismissed, its pictures go back to the timeline.
  const dismissed = planCategory(items, ctx({ edits: [{ category: 'inbox', op: 'dismiss', members: lake.map((item) => item.id) }] }));
  assertEquals(dismissed.groups.filter((group) => group.kind === 'seed').length, 1);
  assertPartition(items, dismissed.groups);
});

Deno.test('pictures dated to a year or a month go to period lanes per folder, and undated ones to undated lanes; never at an instant', () => {
  const year = [photo('1974-12-31T23:00:00Z', { takenAt: '1975', precision: 'year' }), photo('1974-12-31T23:00:00Z', { takenAt: '1975', precision: 'year' })];
  const month = [photo('1975-05-31T23:00:00Z', { takenAt: '1975-06', precision: 'month' })];
  const none = [photo('2000-01-01T00:00:00Z', { precision: 'none', timeMs: Number.NaN, takenAt: undefined, day: undefined })];
  const plan = planCategory([...year, ...month, ...none], ctx());
  const keys = plan.groups.map((group) => [group.key, group.kind, group.precision, group.items.length]);
  assertEquals(keys, [['period:1975:batch', 'loose', 'year', 2], ['period:1975-06:batch', 'loose', 'month', 1], ['undated:batch', 'undated', undefined, 1]]);
  assertEquals(plan.groups[0].lane, { kind: 'period', folder: 'upload-2026-10-01', chunk: 1, period: '1975' });
});

Deno.test('significance: a big day and a trip are kept, a small day at home is not', () => {
  // A usual day of two shots, most days of the year.
  const usual = Array.from({ length: 9 }, (_, d) => run(`2019-03-${String(d + 1).padStart(2, '0')}T12:00:00Z`, 2, 60)).flat();
  const small = run('2019-05-04T10:00:00Z', 3, 30);
  const big = run('2019-05-11T10:00:00Z', 12, 10);
  const trip = [...run('2019-07-01T10:00:00Z', 3, 30, GBG), ...run('2019-07-02T10:00:00Z', 3, 30, GBG)];
  const items = [...usual, ...small, ...big, ...trip];
  const normal = planCategory(items, ctx());
  assertEquals(normal.baselines['2019'], 2);
  const events = normal.groups.filter((group) => group.kind === 'event' || group.kind === 'trip');
  assertEquals(events.map((group) => [group.kind, group.significance?.reason, group.items.length]), [['event', 'size', 12], ['trip', 'trip', 6]]);
  assertEquals(normal.groups.filter((group) => group.kind === 'loose').map((group) => [group.key, group.items.length]), [['loose:2019', 21]]);
  assertPartition(items, normal.groups);
});

Deno.test('an occasion, guests and a named place each keep a day', () => {
  const eve = run('2019-12-24T15:00:00Z', 3, 30);
  const guests = run('2019-03-09T15:00:00Z', 3, 30, { persons: ['visitor'] });
  const place = run('2019-04-13T15:00:00Z', 4, 30);
  const plain = run('2019-04-27T15:00:00Z', 3, 30);
  const items = [...eve, ...guests, ...place, ...plain];
  const plan = planCategory(items, ctx({ isGuest: (id) => id === 'visitor', atPlace: (members) => members.includes(place[0]) }));
  assertEquals(plan.groups.filter((group) => group.kind === 'event').map((group) => group.significance?.reason).sort(), ['guests', 'occasion', 'place']);
  assertEquals(plan.groups.find((group) => group.kind === 'loose')?.items.length, 3);
});

Deno.test('Everyday lanes: a year, months above 400 items once and for good, and a month chunked at day boundaries above 1,000', () => {
  const few = run('2014-06-01T10:00:00Z', 2, 600);
  assertEquals(planCategory(few, ctx()).groups.map((group) => group.key), ['loose:2014']);
  // An earlier run split the year: it stays split however few remain.
  const split = planCategory(few, ctx({ granularity: { 'loose:2014': 'month' } }));
  assertEquals(split.groups.map((group) => group.key), ['loose:2014-06']);
  assertEquals(split.granularity['loose:2014'], 'month');
  // Over 400 in a year: by month, and the plan says so for the next run.
  const many = Array.from({ length: 450 }, (_, i) => photo(new Date(Date.parse('2015-01-01T12:00:00Z') + i * 18 * HOUR).toISOString()));
  const monthly = planCategory(many, ctx({ home: undefined }));
  assert(monthly.groups.filter((group) => group.kind === 'loose').every((group) => /^loose:\d{4}-\d{2}$/.test(group.key!)));
  assertEquals(monthly.granularity['loose:2015'], 'month');
  assertPartition(many, monthly.groups);
});

Deno.test('edits: a cut splits a day; a join holds two together; a dismissal demotes; an assignment moves', () => {
  // A usual day of one shot, most days of the year, beside a busy Saturday.
  const usual = Array.from({ length: 9 }, (_, d) => run(`2019-03-${String(d + 1).padStart(2, '0')}T12:00:00Z`, 1)).flat();
  const morning = run('2019-05-11T08:00:00Z', 6, 10);
  const later = run('2019-05-11T10:00:00Z', 6, 10);
  const items = [...usual, ...morning, ...later];
  const events = (groups: PlannedGroup[]) => groups.filter((group) => group.kind !== 'loose');
  assertEquals(events(planCategory(items, ctx()).groups).map((group) => [group.kind, group.items.length]), [['event', 12]]);

  const cut: StagingEdit = { category: 'inbox', op: 'cut', after: morning[5].id };
  const cutPlan = planCategory(items, ctx({ edits: [cut] }));
  assertEquals(events(cutPlan.groups).map((group) => [group.items.length, group.significance?.reason]), [[6, 'size'], [6, 'size']]);
  // Pieces too small to stand alone are kept as the person's.
  const pair = [...run('2019-05-18T08:00:00Z', 2, 10), ...run('2019-05-18T08:30:00Z', 2, 10)];
  const pairCut: StagingEdit = { category: 'inbox', op: 'cut', after: pair[1].id };
  assertEquals(events(planCategory([...usual, ...pair], ctx({ edits: [pairCut] })).groups).map((group) => [group.items.length, group.significance?.reason]), [[2, 'edited'], [
    2,
    'edited',
  ]]);

  // Two small days at home a week apart, joined by a person: one group.
  const a = run('2019-06-01T12:00:00Z', 2, 30);
  const b = run('2019-06-08T12:00:00Z', 2, 30);
  const join: StagingEdit = { category: 'inbox', op: 'join', first: a[0].id, last: b[1].id };
  assertEquals(planCategory([...a, ...b], ctx({ edits: [join] })).groups.map((group) => [group.kind, group.items.length]), [['event', 4]]);
  // Bounded, a run lifted out of its day stays apart from the rest of it.
  const day = run('2019-06-15T12:00:00Z', 6, 10);
  const lifted: StagingEdit = { category: 'inbox', op: 'join', first: day[2].id, last: day[3].id, bounded: true };
  assertEquals(planCategory(day, ctx({ edits: [lifted] })).groups.map((group) => group.items.length), [2, 2, 2]);

  const dismiss: StagingEdit = { category: 'inbox', op: 'dismiss', members: [...morning, ...later].map((item) => item.id) };
  assertEquals(kinds(planCategory(items, ctx({ edits: [dismiss] })).groups), ['loose']);

  const stray = photo('2019-08-01T12:00:00Z');
  const assign: StagingEdit = { category: 'inbox', op: 'assign', items: [stray.id], with: morning[0].id };
  const assigned = planCategory([...items, stray], ctx({ edits: [assign] }));
  assertEquals(events(assigned.groups).map((group) => [group.kind, group.items.length]), [['event', 13]]);
  assertPartition([...items, stray], assigned.groups);
});

Deno.test('edits: of cuts and joins about one boundary, the latest made holds', () => {
  const [one, two] = [run('2019-06-01T10:00:00Z', 12, 10), run('2019-06-02T10:00:00Z', 12, 10)];
  const items = [...one, ...two];
  const cut = (after: PlanItem): StagingEdit => ({ category: 'inbox', op: 'cut', after: after.id });
  const join = (first: PlanItem, last: PlanItem, bounded = false): StagingEdit => ({
    category: 'inbox',
    op: 'join',
    first: first.id,
    last: last.id,
    ...(bounded ? { bounded } : {}),
  });
  const plan = (of: PlanItem[], ...edits: StagingEdit[]) => {
    const made = planCategory(of, ctx({ edits }));
    assertPartition(of, made.groups);
    return made;
  };
  const sizes = (of: PlanItem[], ...edits: StagingEdit[]) => plan(of, ...edits).groups.map((group) => [group.kind, group.items.length]);
  const events = (...counts: number[]) => counts.map((count) => ['event', count]);
  const whole = join(items[0], items[23]);

  assertEquals(sizes(items, whole), events(24));
  assertEquals(sizes(items, whole, cut(items[11])), events(12, 12));
  assertEquals(sizes(items, whole, cut(items[5])), events(6, 18));
  assertEquals(sizes(items, whole, join(items[6], items[11], true)), events(6, 6, 12));
  // Merged again, the group is whole, whatever was cut before; undone, the cut is back.
  assertEquals(sizes(items, cut(items[5]), whole), events(24));
  assertEquals(sizes(items, join(items[6], items[11], true), whole), events(24));
  assertEquals(sizes(items, whole, cut(items[5]), whole, cut(items[17])), events(18, 6));
  // A later join of some of it leaves the cuts outside it.
  assertEquals(sizes(items, whole, cut(items[5]), cut(items[17]), join(items[0], items[11])), events(18, 6));

  // Joined across a week and cut there again: each side is a group, a single photo too.
  const far = [...run('2019-07-01T12:00:00Z', 1), ...run('2019-07-08T12:00:00Z', 2, 30)];
  const across = join(far[0], far[2]);
  assertEquals(sizes(far, across), events(3));
  assertEquals(sizes(far, across, cut(far[0])), events(1, 2));
  assertEquals(sizes(far, across, join(far[1], far[2], true)), events(1, 2));
  // The run stays one segment, so a plan of a part of the category has both ends of the join.
  assertEquals(plan(far, across, cut(far[0])).segments.length, 1);
  // A cut at a pause no join covers says nothing: there is a boundary already.
  assertEquals(plan(far, cut(far[0])).segments.length, 2);
  assertEquals(sizes(far, cut(far[0])), [['loose', 3]]);
});

Deno.test('edits: a new group or a cut holds over an older dismissal or assignment, and the other way round', () => {
  // Two busy days a week apart, and a quiet one later.
  const items = [...run('2019-06-01T10:00:00Z', 12, 10), ...run('2019-06-08T10:00:00Z', 12, 10), photo('2019-07-20T12:00:00Z')];
  // Quiet days, for the busy ones to stand out from.
  const usual = Array.from({ length: 9 }, (_, d) => photo(`2019-03-0${d + 1}T12:00:00Z`));
  const ids = (from: number, to: number) => items.slice(from, to + 1).map((item) => item.id);
  const dismiss = (from: number, to: number): StagingEdit => ({ category: 'inbox', op: 'dismiss', members: ids(from, to) });
  const assign = (from: number, to: number, into: number): StagingEdit => ({ category: 'inbox', op: 'assign', items: ids(from, to), with: items[into].id });
  const join = (from: number, to: number, bounded = true): StagingEdit => ({ category: 'inbox', op: 'join', first: items[from].id, last: items[to].id, bounded });
  const cut = (after: number): StagingEdit => ({ category: 'inbox', op: 'cut', after: items[after].id });
  /** The groups that are no lane, each as its members' indexes. */
  const events = (...edits: StagingEdit[]) => {
    const { groups } = planCategory([...usual, ...items], ctx({ edits }));
    assertPartition([...usual, ...items], groups);
    return groups.filter((group) => group.kind !== 'loose').map((group) => group.items.map((item) => items.indexOf(item)));
  };
  const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
  const [one, two] = [range(0, 11), range(12, 23)];

  assertEquals(events(dismiss(0, 11)), [two]);
  assertEquals(events(dismiss(0, 11), join(0, 11)), [one, two]);
  assertEquals(events(join(0, 11), dismiss(0, 11)), [two]);
  assertEquals(events(dismiss(0, 11), join(0, 11), dismiss(0, 11)), [two]);
  // What a new group leaves behind of a dismissed one stays in Everyday.
  assertEquals(events(dismiss(0, 11), join(0, 2)), [range(0, 2), two]);
  assertEquals(events(dismiss(0, 11), join(3, 5)), [range(3, 5), two]);
  // A new group split again, and its half dismissed.
  assertEquals(events(dismiss(0, 11), join(0, 11), cut(5)), [range(0, 5), range(6, 11), two]);
  assertEquals(events(dismiss(0, 11), join(0, 11), cut(5), dismiss(0, 5)), [range(6, 11), two]);
  // Half a day dismissed once, before the rest of it came: the day is a group, and cut there both halves are.
  assertEquals(events(dismiss(0, 5)), [one, two]);
  assertEquals(events(dismiss(0, 5), cut(5)), [range(0, 5), range(6, 11), two]);
  assertEquals(events(cut(5), dismiss(0, 5)), [range(6, 11), two]);

  assertEquals(events(assign(0, 2, 20)), [range(3, 11), [0, 1, 2, ...two]]);
  assertEquals(events(assign(0, 2, 20), join(0, 2)), [range(0, 2), range(3, 11), two]);
  assertEquals(events(join(0, 2), assign(0, 2, 20)), [range(3, 11), [0, 1, 2, ...two]]);
  // Only the items the join covers are let go, and a later assignment takes them again.
  assertEquals(events(assign(0, 2, 20), join(0, 1)), [range(0, 1), range(3, 11), [2, ...two]]);
  assertEquals(events(assign(0, 2, 20), join(0, 2), assign(1, 1, 20)), [[0, 2], range(3, 11), [1, ...two]]);
  // The group they were moved into dismissed, they are where they were.
  assertEquals(events(assign(0, 2, 20), { category: 'inbox', op: 'dismiss', members: [...ids(0, 2), ...ids(12, 23)] }), [one]);

  // One photo alone in its days, moved and then made a group of its own.
  assertEquals(events(join(24, 24)), [one, two, [24]]);
  assertEquals(events(assign(24, 24, 20), join(24, 24)), [one, two, [24]]);
  assertEquals(events(join(24, 24), dismiss(24, 24)), [one, two]);
});

Deno.test('edits: photos moved into a group stay with it when some of it leaves, and do not weaken a dismissal of what they left', () => {
  // Two busy days a week apart, among quiet ones; what is moved goes with the second, or the first.
  const usual = Array.from({ length: 9 }, (_, d) => photo(`2019-03-0${d + 1}T12:00:00Z`));
  const items = [...run('2019-06-01T10:00:00Z', 12, 10), ...run('2019-06-08T10:00:00Z', 12, 10)];
  const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
  const ids = (indexes: number[]) => indexes.map((i) => items[i].id);
  const assign = (moved: number[], [first, ...others]: number[]): StagingEdit => ({
    category: 'inbox',
    op: 'assign',
    items: ids(moved),
    with: items[first].id,
    ...(others.length > 0 ? { others: ids(others) } : {}),
  });
  const dismiss = (...members: number[]): StagingEdit => ({ category: 'inbox', op: 'dismiss', members: ids(members) });
  const lift = (first: number, last: number): StagingEdit => ({ category: 'inbox', op: 'join', first: items[first].id, last: items[last].id, bounded: true });
  /** The groups that are no lane, each as its members' indexes, with the photos `gone` filed. */
  const events = (edits: StagingEdit[], gone: number[] = [], over: Partial<PlanContext> = {}) => {
    const left = [...usual, ...items.filter((_, i) => !gone.includes(i))];
    const { groups } = planCategory(left, ctx({ edits, ...over }));
    assertPartition(left, groups);
    return groups.filter((group) => group.kind !== 'loose').map((group) => group.items.map((item) => items.indexOf(item))).sort((a, b) => a[0] - b[0]);
  };
  const [one, two] = [range(0, 11), range(12, 23)];
  const moved = assign([0], two);

  assertEquals(events([moved]), [[0, ...two], range(1, 11)]);
  // The first photo of the group made a new group with the next, or filed: the moved one stays with the rest.
  assertEquals(events([moved, lift(12, 13)]), [[0, ...range(14, 23)], range(1, 11), [12, 13]]);
  assertEquals(events([moved], [12]), [[0, ...range(13, 23)], range(1, 11)]);
  assertEquals(events([moved, assign([12], range(1, 11))]), [[0, ...range(13, 23)], range(1, 12)]);
  // All of the group made a new one without it: it is where it was, as with an older edit, which names one photo.
  assertEquals(events([moved, lift(12, 23)]), [one, two]);
  assertEquals(events([assign([0], [12]), lift(12, 13)]), [one, [12, 13], range(14, 23)]);
  // A new group made before the move is what it was moved into.
  assertEquals(events([lift(12, 13), assign([0], [12, 13])]), [[0, 12, 13], range(1, 11), range(14, 23)]);

  // The rest of a group called not a group, after some of it was moved, or before: it is none.
  const three = assign([0, 1, 2], two);
  assertEquals(events([three, dismiss(...range(3, 11))]), [[0, 1, 2, ...two]]);
  assertEquals(events([dismiss(...range(3, 11)), three]), [[0, 1, 2, ...two]]);
  assertEquals(events([assign([0, 1, 2], [12]), dismiss(...range(3, 11))]), [[0, 1, 2, ...two]]);
  // Nor when the moved ones come back: their group filed, dismissed, or they put back among them.
  assertEquals(events([three, dismiss(...range(3, 11))], two), []);
  assertEquals(events([three, dismiss(...range(3, 11)), dismiss(0, 1, 2, ...two)]), []);
  assertEquals(events([three, dismiss(...range(3, 11)), assign([0, 1, 2], range(3, 11))]), [two]);
  // Photos moved within the group count, and those made a group again since.
  assertEquals(events([assign([0, 1, 2], range(3, 11)), dismiss(...range(3, 11))]), [one, two]);
  assertEquals(events([three, dismiss(...range(3, 11)), lift(0, 2)]), [[0, 1, 2], two]);

  // A photo of the group with another date or in a named folder is not followed; a split leaves them with the first part.
  const dated = items.map((item, i) => i === 12 ? { ...item, timeMs: items[11].timeMs + 60_000, takenAt: '2019-06-01T11:51:00' } : item);
  const { groups } = planCategory([...usual, ...dated], ctx({ edits: [moved] }));
  assertEquals(groups.find((group) => group.items.some((item) => item.id === items[0].id))!.items.map((item) => dated.findIndex(({ id }) => id === item.id)), [
    0,
    ...range(13, 23),
  ]);
  assertEquals(events([moved, { category: 'inbox', op: 'cut', after: items[17].id }]), [range(0, 0).concat(range(12, 17)), range(1, 11), range(18, 23)]);

  // The group some were moved into called not a group says nothing of the rest of theirs, moved elsewhere before or after.
  const third = run('2019-06-15T10:00:00Z', 12, 10);
  const away: StagingEdit = { category: 'inbox', op: 'assign', items: ids(range(4, 10)), with: third[0].id, others: third.slice(1).map((item) => item.id) };
  const into = assign([0, 1, 2, 3], two);
  const over = dismiss(0, 1, 2, 3, ...two);
  for (const edits of [[into, over, away], [into, away, over]]) {
    const left = planCategory([...usual, ...items, ...third], ctx({ edits })).groups.find((group) => group.items.some((item) => item.id === items[11].id))!;
    assertEquals([left.kind, left.items.length], ['event', 5]);
  }

  // A named folder too.
  for (const item of items.slice(0, 12)) item.folderId = 'lake';
  assertEquals(events([dismiss(...range(3, 11))]), [one, two]);
  assertEquals(events([three, dismiss(...range(3, 11))]), [[0, 1, 2, ...two]]);
});

Deno.test('edits: a named folder dismissed stays none when its photos are made a group again', () => {
  const lake = run('2019-06-01T10:00:00Z', 6, 10, { folderId: 'lake' });
  const dismiss: StagingEdit = { category: 'inbox', op: 'dismiss', members: lake.map((item) => item.id) };
  const join: StagingEdit = { category: 'inbox', op: 'join', first: lake[0].id, last: lake[5].id, bounded: true };
  assertEquals(kinds(planCategory(lake, ctx({ edits: [dismiss] })).groups), ['loose']);
  assertEquals(planCategory(lake, ctx({ edits: [dismiss, join] })).groups.map((group) => [group.kind, group.items.length]), [['event', 6]]);
});

Deno.test('edits: a cut, a join and a new group hold when the photos they name have left', () => {
  // Three days of twelve photos four days apart, merged into one group.
  const items = [...run('2019-06-01T10:00:00Z', 12, 10), ...run('2019-06-05T10:00:00Z', 12, 10), ...run('2019-06-09T10:00:00Z', 12, 10)];
  const times = (...named: PlanItem[]) => Object.fromEntries(named.map((item) => [item.id, new Date(item.timeMs).toISOString()]));
  const join = (of: PlanItem[], first: number, last: number): StagingEdit => ({
    category: 'inbox',
    op: 'join',
    first: of[first].id,
    last: of[last].id,
    times: times(of[first], of[last]),
    sides: {},
  });
  const cut = (of: PlanItem[], at: number, from = 0, to = of.length - 1): StagingEdit => ({
    category: 'inbox',
    op: 'cut',
    after: of[at].id,
    times: times(of[from], of[at], of[at + 1], of[to]),
    sides: { before: [of[from].id, of[at].id], after: [of[at + 1].id, of[to].id] },
  });
  const lift = (of: PlanItem[], first: number, last: number): StagingEdit => ({
    category: 'inbox',
    op: 'join',
    first: of[first].id,
    last: of[last].id,
    bounded: true,
    times: times(of[0], of[first - 1], of[first], of[last], of[last + 1], of[of.length - 1]),
    sides: { before: [of[0].id, of[first - 1].id], after: [of[last + 1].id, of[of.length - 1].id] },
  });
  /** The groups of `of` without those from `from` to `to`, told by the edits alone or, for edits that say only ids, by the organizer. */
  const without = (of: PlanItem[], gone: [number, number], edits: StagingEdit[]) => {
    const left = of.filter((_, i) => i < gone[0] || i > gone[1]);
    const made = (over: Partial<PlanContext>) => {
      const plan = planCategory(left, ctx({ ...over }));
      assertPartition(left, plan.groups);
      return plan.groups.map((group) => [group.kind, group.items.length]);
    };
    const bare = edits.map((edit) => {
      const { times: _t, sides: _s, ...rest } = edit as Extract<StagingEdit, { op: 'cut' }>;
      return rest as StagingEdit;
    });
    return [made({ edits }), made({ edits: bare, times: new Map(of.map((item) => [item.id, item.timeMs])) })];
  };
  const both = (...groups: [PlannedGroup['kind'], number][]) => [groups, groups];
  const whole = join(items, 0, 35);

  assertEquals(without(items, [0, 0], [whole]), both(['event', 35]));
  assertEquals(without(items, [0, 11], [whole, cut(items, 11)]), both(['event', 24]));
  assertEquals(without(items, [11, 11], [whole, cut(items, 11)]), both(['event', 11], ['event', 24]));
  assertEquals(without(items, [14, 16], [whole, lift(items, 14, 16)]), both(['event', 14], ['event', 19]));
  // The later edit still holds, whichever of its photos is gone.
  assertEquals(without(items, [11, 11], [cut(items, 11), whole]), both(['event', 35]));
  assertEquals(without(items, [5, 5], [whole, cut(items, 5), join(items, 0, 11)]), both(['event', 35]));
  // A cut the join after it covered does not come back when the join's first photo leaves.
  assertEquals(without(items, [3, 3], [cut(items, 3), join(items, 3, 35)]), both(['event', 35]));

  // They still hold over a dismissal made before them.
  const dismissal: StagingEdit = { category: 'inbox', op: 'dismiss', members: items.map((item) => item.id) };
  assertEquals(without(items, [0, 0], [dismissal, whole]), both(['event', 35]));
  assertEquals(without(items, [11, 11], [whole, dismissal, cut(items, 11)]), both(['event', 11], ['event', 24]));
  assertEquals(without(items, [0, 0], [whole, dismissal]), both(['loose', 35]));

  // Pieces too small to stand alone stay the person's when the other is filed, whichever it was.
  const day = run('2019-07-01T10:00:00Z', 6, 10);
  assertEquals(without(day, [0, 2], [cut(day, 2)]), both(['event', 3]));
  assertEquals(without(day, [3, 5], [cut(day, 2)])[0], [['event', 3]]);
  assertEquals(without(day, [2, 3], [lift(day, 2, 3)]), both(['event', 2], ['event', 2]));

  // What a cut says of a photo outside a join is the same whether the join's photos are planned or not.
  const [head, middle, tail] = [run('2020-06-05T09:00:00Z', 2, 10), run('2020-06-05T10:00:00Z', 12, 10), run('2020-06-09T10:00:00Z', 12, 10)];
  const group = [...head, ...middle, ...tail];
  const parted = [join(group, 2, 25), cut(group, 13)];
  const made = new Map(parted.map((each) => [each, '\uffff']));
  const kindsOf = (of: PlanItem[]) => planCategory(of, ctx({ edits: parted, made })).groups.map((each) => [each.kind, each.items.length]);
  assertEquals(kindsOf([...head, ...tail]), [['event', 2], ['event', 12]]);
  assertEquals(kindsOf(head), [['event', 2]]);

  // Photos that came after everything an edit was about had left are grouped as if it were not there.
  const late = [...run('2019-06-02T12:00:00Z', 1), ...run('2019-06-08T12:00:00Z', 1)];
  const edits = [whole, cut(items, 11)];
  const spent = planCategory(late, ctx({ edits, made: new Map(edits.map((edit) => [edit, late[0].id])) }));
  assertEquals(spent.groups.map((group) => [group.kind, group.items.length]), [['loose', 2]]);

  // Photos that were no part of what was cut are not made a group by it: a walk the evening before.
  const near = [...run('2019-06-30T18:00:00Z', 2, 10), ...day];
  assertEquals(without(near, [2, 4], [cut(near, 4, 2)])[0], [['event', 3], ['loose', 2]]);
});

Deno.test("a photo from a phone's messenger folder, as its Takeout sidecar names it, is clutter", () => {
  const saved = run('2019-06-01T10:00:00Z', 3, 5, { localFolder: 'WhatsApp Images' });
  const own = run('2019-06-01T10:01:00Z', 5);
  const plan = planCategory([...saved, ...own], ctx());
  const clutter = plan.groups.filter((group) => group.kind === 'clutter');
  assertEquals(clutter.flatMap((group) => group.items.map((item) => item.id)).sort(), saved.map((item) => item.id).sort());
  assertPartition([...saved, ...own], plan.groups);
});

Deno.test('every item is in exactly one group, whatever the mix', () => {
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const items: PlanItem[] = [];
  for (let i = 0; i < 2_000; i++) {
    const at = new Date(Date.parse('2016-01-01T00:00:00Z') + Math.floor(random() * 3 * 365 * 24 * 60) * MIN).toISOString();
    const roll = random();
    const folderId = random() < 0.1 ? 'lake' : random() < 0.1 ? 'dcim' : 'batch';
    const where = random() < 0.4 ? (random() < 0.8 ? STHLM : GBG) : {};
    if (roll < 0.05) items.push(photo(at, { folderId, precision: 'none', timeMs: Number.NaN, takenAt: undefined, day: undefined }));
    else if (roll < 0.08) items.push(photo(at, { folderId, precision: 'year', takenAt: at.slice(0, 4) }));
    else if (roll < 0.12) items.push(photo(at, { folderId, name: `Screenshot_${i}.png` }));
    else items.push(photo(at, { folderId, ...where, ...(random() < 0.2 ? { persons: [random() < 0.5 ? 'p1' : 'p2'] } : {}) }));
  }
  assertPartition(items, planCategory(items, ctx()).groups);
  // The same items in another order plan the same groups.
  const shuffled = items.toSorted(() => random() - 0.5);
  const ids = (plan: { groups: PlannedGroup[] }) => plan.groups.map((group) => group.items.map((item) => item.id).sort().join()).sort();
  assertEquals(ids(planCategory(shuffled, ctx())), ids(planCategory(items, ctx())));
});
