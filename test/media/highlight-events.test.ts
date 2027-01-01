/**
 * The events of highlights: what makes one, which are left out as sad occasions, what each is worth,
 * and which pictures show it. The people, places and albums are invented.
 */

import { ALBUMS_ROOT } from '@archive/paths';
import { assert, assertEquals } from '@std/assert';
import { type Candidate, eventsOf, isSadName, type Look, type Person, pickHighlights, withoutSad } from '@archive/media/highlight-events';

const HOME = { lat: 55.1, lng: 13.2 };
const FAR = { lat: 62.4, lng: 17.3 };

type Extra = Partial<Omit<Candidate, 'id' | 'at' | 'day' | 'media'>>;

/** A picture taken at the wall clock `takenAt` (UTC here), whose id is its name. */
const picture = (name: string, takenAt: string, extra: Extra = {}): Candidate => ({
  id: name,
  media: { path: `${extra.album ?? `${ALBUMS_ROOT}/Everything`}/${name}`, takenAt, takenAtUtc: `${takenAt}Z`, mimetype: 'image/jpeg' },
  at: Date.parse(`${takenAt}Z`),
  day: takenAt.slice(0, 10),
  persons: [],
  starred: false,
  staged: false,
  ...extra,
});

/** `count` pictures of one day, `minutes` apart from `hour`, named `<name><n>`. */
const day = (name: string, date: string, count: number, extra: Extra = {}, { hour = 10, minutes = 20 } = {}): Candidate[] =>
  Array.from({ length: count }, (_, i) => {
    const time = new Date(Date.parse(`${date}T00:00:00Z`) + (hour * 60 + i * minutes) * 60_000).toISOString().slice(0, 19);
    return picture(`${name}${i}`, time, extra);
  });

/** A look of its own for each `axis`: pictures of two axes have nothing alike. */
const look = (axis: number, extra: Partial<Look> = {}): Look => {
  const vector = new Float32Array(64);
  vector[axis] = 1;
  return { vector, joy: 0, poor: 0, sad: false, ...extra };
};
const looksOf = (items: Candidate[], of: (item: Candidate, i: number) => Look = (_, i) => look(i % 64)) => new Map(items.map((item, i) => [item.id, of(item, i)]));

const NOBODY = new Map<string, Person>();
const sorted = (...groups: Candidate[][]) => groups.flat().sort((a, b) => a.at - b.at);
const album = (slug: string) => `${ALBUMS_ROOT}/${slug}`;
const NONE: Parameters<typeof withoutSad>[2] = { exclude: [], include: [], labelled: new Map<string, Set<string>>() };
const ids = (items: Candidate[]) => items.map((item) => item.id);

/** Ten days at home, so that home is where most days are. */
const atHome = (): Candidate[] => Array.from({ length: 10 }, (_, i) => day(`home${i}-`, `2025-02-${String(i + 1).padStart(2, '0')}`, 1, HOME)).flat();

Deno.test('eventsOf: a short album is an event, with what was taken near its time', () => {
  const party = day('party', '2025-03-08', 3, { album: album('Party') });
  const near = picture('near', '2025-03-08T11:30:00');
  const later = picture('later', '2025-03-08T20:00:00');
  const events = eventsOf(sorted(party, [near, later]), new Map([[album('Party'), 'The party']]), NOBODY);
  assertEquals(events.map((event) => [event.album, ids(event.items)]), [[album('Party'), ['party0', 'party1', 'party2', 'near']], [undefined, ['later']]]);
  assertEquals(events[0].title, 'The party');
});

Deno.test('eventsOf: an album over many weeks is not an event', () => {
  const items = sorted(day('a', '2025-01-05', 2, { album: album('Garden') }), day('b', '2025-06-05', 2, { album: album('Garden') }));
  const events = eventsOf(items, new Map(), NOBODY);
  assertEquals(events.map((event) => [event.album, ids(event.items)]), [[undefined, ['a0', 'a1']], [undefined, ['b0', 'b1']]]);
});

Deno.test('eventsOf: days away from home are a trip, one day away an outing, a holiday an occasion', () => {
  const items = sorted(
    atHome(),
    day('trip-a', '2025-07-10', 2, FAR),
    day('trip-b', '2025-07-11', 2, FAR),
    day('out', '2025-09-14', 2, FAR),
    day('xmas', '2025-12-24', 2, HOME),
  );
  const events = eventsOf(items, new Map(), NOBODY);
  const kindOf = (id: string) => events.find((event) => ids(event.items).includes(id))!;
  assertEquals([kindOf('trip-a0').kind, kindOf('trip-a0').days], ['trip', ['2025-07-10', '2025-07-11']]);
  assertEquals(kindOf('out0').kind, 'outing');
  assertEquals(kindOf('xmas0').kind, 'occasion');
  assertEquals(kindOf('home0-0').kind, 'everyday');
});

Deno.test('eventsOf: a burst is shown by one picture, its best, and by every starred one', () => {
  const people = new Map([['anna', { name: 'Anna', weight: 1 }]]);
  const burst = day('b', '2025-03-01', 3, {}, { minutes: 0.05 });
  burst[1].persons = ['anna'];
  assertEquals(ids(eventsOf(burst, new Map(), people)[0].shown), ['b1']);
  burst[0].starred = burst[2].starred = true;
  assertEquals(ids(eventsOf(burst, new Map(), people)[0].shown), ['b0', 'b2']);
});

Deno.test('isSadName: funerals and the like, whatever the case and accents', () => {
  for (const name of ['Farfars Begravning', 'Bisättning', 'minnesstund_2025', "Grandpa's funeral", 'Memorial service']) assert(isSadName(name), name);
  for (const name of ['Wedding', 'Memorial Park', 'Jordgubbar', 'Gravity']) assert(!isSadName(name), name);
});

Deno.test('withoutSad: a sad title, label or pictures leave an event out, and say why', () => {
  const titled = day('t', '2025-01-10', 3, { album: album('Funeral') });
  const labelled = day('l', '2025-02-10', 3, { album: album('April') });
  const seen = day('p', '2025-03-10', 8, { album: album('Church') });
  const few = day('f', '2025-04-10', 8, { album: album('Fete') });
  const items = sorted(titled, labelled, seen, few);
  // Three of eight are sad in one album, two of eight in the other.
  const looks = looksOf(items, (item, i) => look(i % 64, { sad: ['p0', 'p1', 'p2', 'f0', 'f1'].includes(item.id) }));
  const { events, left } = withoutSad(eventsOf(items, new Map(), NOBODY), looks, {
    ...NONE,
    labelled: new Map([['Begravning', new Set([album('April')])]]),
  });
  assertEquals(events.map((event) => event.album), [album('Fete')]);
  assertEquals(left.map((event) => [event.title, event.count, event.why]), [['Funeral', 3, 'title'], ['April', 3, 'label'], ['Church', 8, 'pictures']]);
});

Deno.test('withoutSad: a day with a sad occasion takes what else was taken that day', () => {
  const items = sorted(day('f', '2025-05-02', 3, { album: album('Funeral') }), [picture('evening', '2025-05-02T21:00:00')], day('o', '2025-05-03', 2));
  const { events, left } = withoutSad(eventsOf(items, new Map(), NOBODY), new Map(), NONE);
  assertEquals(events.map((event) => ids(event.items)), [['o0', 'o1']]);
  assertEquals(left.map((event) => event.why), ['title', 'same-day']);
});

Deno.test('withoutSad: --include keeps an event and --exclude leaves one out, named in any way', () => {
  const items = sorted(day('f', '2025-05-02', 2, { album: album('Funeral') }), day('s', '2025-08-09', 2, { album: album('Summer_Party') }));
  const events = eventsOf(items, new Map([[album('Funeral'), 'Funeral'], [album('Summer_Party'), 'Crayfish by the lake']]), NOBODY);
  const labelled = new Map([['Fun', new Set([album('Summer_Party')])]]);
  const kept = (exclude: string[], include: string[]) => withoutSad(events, new Map(), { exclude, include, labelled }).events.map((event) => event.album);

  assertEquals(kept([], []), [album('Summer_Party')]);
  for (const name of [`${album('Funeral')}/`, 'funeral', '2025-05', '2025-05-02']) assertEquals(kept([], [name]), [album('Funeral'), album('Summer_Party')], name);
  for (const name of [album('Summer_Party'), 'summer party', 'crayfish', 'fun', '2025-08']) assertEquals(kept([name], []), [], name);
  assertEquals(withoutSad(events, new Map(), { exclude: ['crayfish'], include: ['crayfish'], labelled }).left.map((event) => event.why), ['title', 'asked']);
});

Deno.test('pickHighlights: an event is shown by two to four pictures before any has more', () => {
  const items = sorted(day('few', '2025-03-01', 3), day('many', '2025-05-01', 30));
  const events = eventsOf(items, new Map(), NOBODY);
  const { picked, events: shown } = pickHighlights(events, looksOf(items), NOBODY, 6);
  assertEquals(shown.map((event) => [event.from, event.of, event.paths.length]), [['2025-03-01', 3, 2], ['2025-05-01', 30, 4]]);
  assertEquals(picked.length, 6);
  assertEquals(ids(picked), ids(picked.toSorted((a, b) => a.at - b.at)));
  // Room left over goes to the events, and no more is chosen than there is.
  assertEquals(pickHighlights(events, looksOf(items), NOBODY, 100).picked.length, 33);
});

Deno.test('pickHighlights: a trip of many days has more pictures than a day', () => {
  const trip = Array.from({ length: 6 }, (_, i) => day(`trip${i}-`, `2025-07-1${i}`, 5, FAR)).flat();
  const items = sorted(atHome(), trip, day('many', '2025-09-01', 30, HOME));
  const events = eventsOf(items, new Map(), NOBODY).filter((event) => event.days[0] >= '2025-07');
  const shown = pickHighlights(events, looksOf(items), NOBODY, 11).events;
  assertEquals(shown.map((event) => [event.kind, event.paths.length]), [['trip', 7], ['everyday', 4]]);
});

Deno.test('pickHighlights: every starred picture is in while there is room, shared among the events', () => {
  const items = sorted(day('a', '2025-03-01', 5), day('b', '2025-05-01', 5));
  for (const item of items) item.starred = ['a0', 'a1', 'a2', 'b0'].includes(item.id);
  const events = eventsOf(items, new Map(), NOBODY);
  assertEquals(ids(pickHighlights(events, looksOf(items), NOBODY, 2).picked), ['a0', 'b0']);
  const all = ids(pickHighlights(events, looksOf(items), NOBODY, 4).picked);
  assertEquals(all, ['a0', 'a1', 'a2', 'b0']);
});

Deno.test('pickHighlights: no poor, sad or near-identical picture is chosen', () => {
  const items = day('a', '2025-03-01', 5);
  const looks = new Map([
    ['a0', look(0)],
    ['a1', look(0)],
    ['a2', look(2, { poor: 1 })],
    ['a3', look(3, { sad: true })],
    ['a4', look(4)],
  ]);
  const { picked } = pickHighlights(eventsOf(items, new Map(), NOBODY), looks, NOBODY, 10);
  assertEquals(ids(picked), ['a0', 'a4']);
});

Deno.test('pickHighlights: pictures of the people who count go first', () => {
  const people = new Map([['anna', { name: 'Anna', weight: 1 }]]);
  const items = day('a', '2025-03-01', 5);
  items[3].persons = ['anna'];
  assertEquals(ids(pickHighlights(eventsOf(items, new Map(), people), looksOf(items), people, 1).picked), ['a3']);
});

Deno.test('pickHighlights: the event worth more is shown first, by who is in it and what it is', () => {
  const people = new Map([['anna', { name: 'Anna', weight: 1 }], ['bo', { name: 'Bo', weight: 1 }]]);
  const items = sorted(day('plain', '2025-03-01', 3), day('party', '2025-05-01', 3, { album: album('Party'), persons: ['anna', 'bo'] }));
  const events = eventsOf(items, new Map(), people);
  const looks = looksOf(items, (item, i) => look(i, { joy: item.album ? 1 : 0 }));
  assertEquals(pickHighlights(events, looks, people, 2).events.map((event) => event.album), [album('Party')]);

  const [plain, party] = pickHighlights(events, looks, people, 6).events;
  assert(party.score > plain.score);
  assert(party.scores.people > plain.scores.people && party.scores.joy > plain.scores.joy && party.scores.significance > plain.scores.significance);
  for (const { score, scores } of [plain, party]) {
    assert(score >= 0 && score <= 100);
    assert(Object.values(scores).every((part) => part >= 0 && part <= 1), JSON.stringify(scores));
  }
});

Deno.test('pickHighlights: a month not yet shown goes before a second event of one', () => {
  const items = sorted(day('a', '2025-03-01', 3), day('b', '2025-03-15', 3), day('c', '2025-09-01', 3));
  const { events } = pickHighlights(eventsOf(items, new Map(), NOBODY), looksOf(items), NOBODY, 4);
  assertEquals(events.map((event) => event.from), ['2025-03-01', '2025-09-01']);
});

Deno.test('withoutSad: a few sad pictures among many do not make an event sad', () => {
  const items = day('p', '2025-03-10', 20, { album: album('Church') });
  const looks = looksOf(items, (_, i) => look(i, { sad: i < 3 }));
  assertEquals(withoutSad(eventsOf(items, new Map(), NOBODY), looks, NONE).left, []);
});

Deno.test('withoutSad: a date names an event only when all of it is in it', () => {
  const items = sorted(day('a', '2025-08-31', 2, { album: album('Camp') }), day('b', '2025-09-01', 2, { album: album('Camp') }));
  const events = eventsOf(items, new Map(), NOBODY);
  assertEquals(withoutSad(events, new Map(), { ...NONE, exclude: ['2025-08'] }).left, []);
  assertEquals(withoutSad(events, new Map(), { ...NONE, exclude: ['2025'] }).left.length, 1);
});

Deno.test('withoutSad: only a short sad occasion takes its days, and never another album or one asked for', () => {
  const funeral = day('f', '2025-05-02', 2, { album: album('Funeral') });
  const other = day('o', '2025-05-02', 2, { album: album('Match') });
  const loose = [picture('evening', '2025-05-02T21:00:00')];
  const events = eventsOf(sorted(funeral, other, loose), new Map(), NOBODY);
  const kept = (extra: Partial<typeof NONE>) => withoutSad(events, new Map(), { ...NONE, ...extra }).events.flatMap((event) => ids(event.items));
  assertEquals(kept({}), ['o0', 'o1']);
  assertEquals(kept({ include: ['2025-05-02'] }), ['f0', 'f1', 'o0', 'o1', 'evening']);

  // Left out because asked to, an event does not take its day along.
  const asked = eventsOf(sorted(other, loose), new Map(), NOBODY);
  assertEquals(withoutSad(asked, new Map(), { ...NONE, exclude: ['match'] }).events.flatMap((event) => ids(event.items)), ['evening']);

  const long = ['2025-05-01', '2025-05-02', '2025-05-03'].flatMap((date) => day(`l${date}-`, date, 1, { album: album('Funeral') }));
  const after = eventsOf(sorted(long, [picture('night', '2025-05-03T21:00:00')]), new Map(), NOBODY);
  assertEquals(withoutSad(after, new Map(), NONE).events.flatMap((event) => ids(event.items)), ['night']);
});

Deno.test('pickHighlights: an event shown by starred pictures alone is listed', () => {
  const items = sorted(day('a', '2025-03-01', 3), day('b', '2025-05-01', 3));
  for (const item of items) item.starred = item.id === 'a0' || item.id === 'b0';
  const { events } = pickHighlights(eventsOf(items, new Map(), NOBODY), looksOf(items), NOBODY, 2);
  assertEquals(events.map((event) => event.paths.length), [1, 1]);
});

Deno.test('pickHighlights: within an event, another time and another day of a trip go first', () => {
  const people = new Map([['anna', { name: 'Anna', weight: 1 }]]);
  // The second best picture is a minute after the best one.
  const close = [
    picture('best', '2025-03-01T10:00:00', { persons: ['anna'] }),
    picture('next', '2025-03-01T10:01:00', { persons: ['anna'] }),
    picture('later', '2025-03-01T15:00:00'),
  ];
  assertEquals(ids(pickHighlights(eventsOf(close, new Map(), people), looksOf(close), people, 2).picked), ['best', 'later']);

  const trip = sorted(atHome(), day('a', '2025-07-10', 3, { ...FAR, persons: ['anna'] }), day('b', '2025-07-11', 3, FAR));
  const events = eventsOf(trip, new Map(), people).filter((event) => event.kind === 'trip');
  const days = pickHighlights(events, looksOf(trip), people, 2).picked.map((item) => item.day);
  assertEquals(days, ['2025-07-10', '2025-07-11']);
});

Deno.test('pickHighlights: a held picture is in beside the count, and a removed one never, nor the rest of its burst', () => {
  const items = day('a', '2025-03-08', 4);
  const [held, removed] = [{ ...items[0], held: true as const }, { ...items[1], starred: true, removed: true as const }];
  const burst = { ...picture('burst', '2025-03-08T10:20:05') };
  const all = [held, removed, burst, items[2], items[3]];
  const looks = looksOf(all);
  const pick = (count: number) => ids(pickHighlights(eventsOf(all, new Map(), NOBODY), looks, NOBODY, count).picked);
  assertEquals(pick(0), ['a0']);
  assertEquals(pick(1).length, 2);
  assertEquals(pick(9), ['a0', 'a2', 'a3']);
});
