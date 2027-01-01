/**
 * The events of a period, how much each is worth in its highlights, and the pictures that show it.
 *
 * Pure: `@archive/media/highlights` hands in what may be chosen, and `@archive/media/highlight-look`
 * what each picture shows. An event is a short album, else what staging's clusterer makes of the
 * rest: a run of days away from home, or a day. How many pictures an event has never counts for it.
 */

import { isRawMimetype, type NodeId } from '@ein/client';
import { dot, unit } from '@archive/labels/classifier';
import type { DatedMedia, HighlightEvent, HighlightEventKind, HighlightScores, LeftOccasion } from '@archive/media/api';
import { clusterMedia, compareItems, rollupClusters, usualLocation } from '@archive/staging/cluster';
import { type CastMember, formatDates, groupName, occasionOf } from '@archive/staging/naming';
import { haversineMeters } from '@archive/staging/scoring';

export type Candidate = {
  id: NodeId;
  media: DatedMedia;
  /** When it was taken, in milliseconds. */
  at: number;
  /** The day it was taken, by its wall clock. */
  day: string;
  camera?: string;
  /** The library album it lies in. */
  album?: string;
  /** Who is in it, by id. */
  persons: NodeId[];
  lat?: number;
  lng?: number;
  /** The town or sight it was taken at. */
  place?: string;
  starred: boolean;
  /** Whether it is still in staging. */
  staged: boolean;
  /** In the album already and to stay there, which takes none of the room for what is chosen. */
  held?: true;
  /** Taken out of the album by a person: never chosen, starred or not. */
  removed?: true;
};

/** What a picture shows, each from 0 to 1. */
export type Look = {
  /** Unit length. */
  vector: Float32Array;
  /** People enjoying themselves. */
  joy: number;
  /** Nothing to show anybody: blurred, dark, a receipt, a parked car. */
  poor: number;
  /** Of a funeral or the like. */
  sad: boolean;
};

export type Person = CastMember & {
  /** How much they count, from 0 to 1. */
  weight: number;
};

/** An event before it is scored. */
type Event = {
  title: string;
  kind: HighlightEventKind;
  album?: string;
  days: string[];
  items: Candidate[];
  /** One picture of each burst, and every starred or held one: what is looked at and chosen from. */
  shown: Candidate[];
};

const HOUR_MS = 3_600_000;
/** Pictures no further apart than this are one moment, which gives one highlight. */
const BURST_MS = 10_000;
/** Within an event, a picture this near one already chosen is held back. */
const NEAR_MS = 10 * 60_000;
/** An album over more days than this is a year's or a person's, not an event. */
const ALBUM_DAYS = 21;
/** A picture in no short album, taken this near one's span, is of the same event. */
const JOIN_MS = 2 * HOUR_MS;
/** Clustering what is in no short album: the pause that parts two events, and the distance. */
const GAP_MS = 6 * HOUR_MS;
const SPLIT_METERS = 5000;
/** The share of a period's days in one area for it to be home. */
const HOME_SHARE = 0.2;
const AWAY_METERS = 30_000;
/** An event is a sad occasion when at least this share, and this many, of its pictures show one. */
const SAD_SHARE = 0.25;
const SAD_PICTURES = 3;
/** A picture as poor as this is chosen only when it is starred. */
const TOO_POOR = 0.6;
/** Two pictures of an event as alike as this are one. */
const SAME_PICTURE = 0.93;
/** Named people beyond this many make a picture no better. */
const PEOPLE_COUNTED = 3;

/** What each part of an event's score counts, of 100. */
const WEIGHTS: Record<keyof HighlightScores, number> = { people: 20, significance: 20, rarity: 20, joy: 15, variety: 10, coverage: 10, place: 5 };
/** The share of the events each kind should come to, and what being short of or past it is worth. */
const KIND_SHARE: Record<HighlightEventKind, number> = { trip: 0.25, occasion: 0.35, outing: 0.15, everyday: 0.25 };
const KIND_WEIGHT = 15;
/** What is left of an event's score when others chosen already cover its days. */
const COVERED_DAYS = 0.6;

const clamp = (value: number): number => Math.min(1, Math.max(0, value));
const mean = (values: number[]): number => values.reduce((sum, value) => sum + value, 0) / values.length;
const byTime = (a: Candidate, b: Candidate): number => a.at - b.at || a.media.path.localeCompare(b.media.path);
const fold = (text: string): string => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replaceAll('_', ' ');

/** The occasions left out unless they are asked for, as their words begin in Swedish and English. */
const SAD_WORDS =
  /(?<!\p{L})(begravning|bisattning|jordfastning|urnsattning|gravsattning|kistlaggning|minnesstund|minnesgudstjanst|gravol|funeral|burial|cremation|memorial service)/u;

/** Whether a title or a label names a funeral or the like. */
export const isSadName = (name: string): boolean => SAD_WORDS.test(fold(name));

/** How good a picture is on its own, by who is in it and what it shows. */
const worth = (item: Candidate, looks: ReadonlyMap<NodeId, Look>, people: ReadonlyMap<NodeId, Person>): number => {
  const look = looks.get(item.id);
  const known = item.persons.reduce((sum, id) => sum + (people.get(id)?.weight ?? 0), 0);
  return 0.4 * Math.min(known, PEOPLE_COUNTED) / PEOPLE_COUNTED + 0.3 * (look?.joy ?? 0) - 0.8 * (look?.poor ?? 0) -
    (isRawMimetype(item.media.mimetype ?? '') ? 0.1 : 0) - (item.staged ? 0.05 : 0);
};

const NO_LOOKS: ReadonlyMap<NodeId, Look> = new Map();

/**
 * One of each burst, the one with most of the people who count, or every starred and held one of it. A
 * burst a person removed a picture of has no other than those: the next one would be nearly the same picture.
 */
const momentsOf = (items: Candidate[], people: ReadonlyMap<NodeId, Person>): Candidate[] => {
  const moments: Candidate[][] = [];
  for (const item of items) {
    const moment = moments.at(-1);
    if (moment && item.at - moment.at(-1)!.at <= BURST_MS) moment.push(item);
    else moments.push([item]);
  }
  return moments.flatMap((moment) => {
    const settled = moment.filter((item) => item.held || (item.starred && !item.removed));
    if (settled.length > 0) return settled;
    if (moment.some((item) => item.removed)) return [];
    return [moment.reduce((best, item) => worth(item, NO_LOOKS, people) > worth(best, NO_LOOKS, people) ? item : best)];
  });
};

/** The commonest place of the items, when a third of those with one share it. */
const placeOf = (items: Candidate[]): string | undefined => {
  const places = items.flatMap((item) => item.place ?? []);
  const [best] = [...Map.groupBy(places, (place) => place)].sort((a, b) => b[1].length - a[1].length);
  return best && best[1].length * 3 >= places.length ? best[0] : undefined;
};

/**
 * The events of `candidates`, which come oldest first, in time order. `titles` names the albums, by path.
 */
export const eventsOf = (candidates: Candidate[], titles: ReadonlyMap<string, string>, people: ReadonlyMap<NodeId, Person>): Event[] => {
  // One position a day: a trip of many pictures is not home for having the most of them.
  const located = [...Map.groupBy(candidates.filter((item) => item.lat !== undefined && item.lng !== undefined), (item) => item.day).values()]
    .map(([item]) => ({ lat: item.lat!, lng: item.lng! }));
  const home = usualLocation(located, HOME_SHARE);
  const isAway = (items: Candidate[]): boolean => {
    const points = items.filter((item) => item.lat !== undefined && item.lng !== undefined);
    if (!home || points.length === 0) return false;
    return points.filter((item) => haversineMeters(item.lat!, item.lng!, home.lat, home.lng) > AWAY_METERS).length * 2 > points.length;
  };

  const albums = new Map<string, Candidate[]>();
  const rest: Candidate[] = [];
  for (const [album, items] of Map.groupBy(candidates, (item) => item.album)) {
    const days = (Date.parse(items.at(-1)!.day) - Date.parse(items[0].day)) / (24 * HOUR_MS) + 1;
    if (album && days <= ALBUM_DAYS) albums.set(album, items);
    else rest.push(...items);
  }
  const spans = [...albums].map(([album, items]) => ({ album, from: items[0].at - JOIN_MS, to: items.at(-1)!.at + JOIN_MS }));
  // The shortest album around a picture is the one most about its time.
  spans.sort((a, b) => (a.to - a.from) - (b.to - b.from));
  const loose = rest.filter((item) => {
    const span = spans.find(({ from, to }) => item.at >= from && item.at <= to);
    if (span) albums.get(span.album)!.push(item);
    return !span;
  });

  const byPath = new Map(loose.map((item) => [item.media.path, item]));
  const clusterItems = loose.map((item) => ({
    path: item.media.path,
    id: item.id,
    timeMs: item.at,
    day: item.day,
    ...(item.camera ? { camera: item.camera } : {}),
    ...(item.lat !== undefined && item.lng !== undefined ? { lat: item.lat, lng: item.lng } : {}),
    ...(item.persons.length > 0 ? { persons: item.persons } : {}),
  })).sort(compareItems);
  const clusters = rollupClusters(clusterMedia(clusterItems, { gapMs: GAP_MS, splitMeters: SPLIT_METERS }), {
    splitMeters: SPLIT_METERS,
    awayMeters: AWAY_METERS,
    home: () => home,
  });

  const eventOf = (unordered: Candidate[], album?: string): Event => {
    const items = unordered.toSorted(byTime);
    const days = [...new Set(items.map((item) => item.day))].sort();
    const cast = [...new Set(items.flatMap((item) => item.persons))].flatMap((id) => people.get(id) ?? []);
    const occasion = occasionOf(days, cast);
    const away = isAway(items);
    const kind = away && days.length > 1 ? 'trip' : album || occasion ? 'occasion' : away ? 'outing' : 'everyday';
    const title = album
      ? titles.get(album) ?? album.split('/').pop()!
      : groupName({ what: occasion, where: placeOf(items), when: formatDates(items.map((item) => item.media.takenAt ?? item.day)) });
    return { title, kind, ...(album ? { album } : {}), days, items, shown: momentsOf(items, people) };
  };
  return [
    ...[...albums].map(([album, items]) => eventOf(items, album)),
    ...clusters.map((cluster) => eventOf(cluster.items.map((item) => byPath.get(item.path)!))),
  ].sort((a, b) => byTime(a.items[0], b.items[0]));
};

/** What names the event whatever else is of its days: its album, or its first picture. */
const pathOf = (event: Event): string => event.album ?? event.items[0].media.path;

/**
 * Whether `asked` names the event: its album by path or slug, a picture of it by path, a day, month or year that all of it is in,
 * words of its title, or a label that is on it (`labelled`: the paths each label is on, by its name).
 */
const isNamedBy = (event: Event, asked: string, labelled: ReadonlyMap<string, ReadonlySet<string>>): boolean => {
  if (asked.startsWith('/')) {
    const path = asked.replace(/\/+$/, '');
    return event.album === path || event.items.some((item) => item.media.path === path);
  }
  if (/^\d{4}(-\d{2}(-\d{2})?)?$/.test(asked)) return event.days.every((day) => day.startsWith(asked));
  const label = [...labelled].find(([name]) => fold(name) === fold(asked))?.[1];
  return fold(event.title).includes(fold(asked)) || (event.album !== undefined && (fold(event.album.split('/').pop()!) === fold(asked) || label?.has(event.album) === true));
};

/**
 * `events` without those left out, and which those are: named by `exclude`, or a sad occasion by its
 * title, a label or its pictures. An event in no album, all of it on the days of sad occasions of at
 * most two days, goes with them. One named by `include` stays.
 */
export const withoutSad = (
  events: Event[],
  looks: ReadonlyMap<NodeId, Look>,
  { exclude, include, labelled }: { exclude: string[]; include: string[]; labelled: ReadonlyMap<string, ReadonlySet<string>> },
): { events: Event[]; left: LeftOccasion[] } => {
  const sadLabels = new Map([...labelled].filter(([name]) => isSadName(name)));
  const sadBy = (event: Event): 'title' | 'label' | 'pictures' | undefined => {
    if (isSadName(event.title)) return 'title';
    if (event.album && [...sadLabels.values()].some((paths) => paths.has(event.album!))) return 'label';
    const sad = event.shown.filter((item) => looks.get(item.id)?.sad).length;
    return sad >= SAD_PICTURES && sad >= SAD_SHARE * event.shown.filter((item) => looks.has(item.id)).length ? 'pictures' : undefined;
  };
  const why = (event: Event): LeftOccasion['why'] | undefined => {
    if (exclude.some((asked) => isNamedBy(event, asked, labelled))) return 'asked';
    return include.some((asked) => isNamedBy(event, asked, labelled)) ? undefined : sadBy(event);
  };
  const reasons = new Map(events.map((event) => [event, why(event)]));
  const sadDays = new Set([...reasons].flatMap(([event, reason]) => reason && event.days.length <= 2 && sadBy(event) ? event.days : []));
  for (const event of events) {
    const asked = include.some((name) => isNamedBy(event, name, labelled));
    if (!reasons.get(event) && !event.album && !asked && event.days.every((day) => sadDays.has(day))) reasons.set(event, 'same-day');
  }
  return {
    events: events.filter((event) => !reasons.get(event)),
    left: events.flatMap((event) => {
      const reason = reasons.get(event);
      if (!reason) return [];
      const asked = exclude.filter((name) => isNamedBy(event, name, labelled));
      return [{
        title: event.title,
        from: event.days[0],
        to: event.days.at(-1)!,
        count: event.items.length,
        why: reason,
        path: pathOf(event),
        ...(asked.length > 0 ? { asked } : {}),
      }];
    }),
  };
};

/** Each value's place among all of them, from 0 to 1; 0.5 for one that is not known. */
const ranks = (values: (number | undefined)[]): number[] => {
  const known = values.filter((value) => value !== undefined).sort((a, b) => a - b);
  return values.map((value) => value === undefined || known.length < 2 ? 0.5 : (known.indexOf(value) + known.lastIndexOf(value)) / 2 / (known.length - 1));
};

const centre = (vectors: Float32Array[]): Float32Array | undefined => {
  if (vectors.length === 0) return undefined;
  const sum = new Float64Array(vectors[0].length);
  for (const vector of vectors) for (let i = 0; i < sum.length; i++) sum[i] += vector[i];
  return unit(sum);
};

const SIGNIFICANCE: Record<HighlightEventKind, number> = { trip: 0.8, occasion: 0.7, outing: 0.4, everyday: 0.2 };

/** What each event's score is made of, from 0 to 1, but for `coverage`, which depends on what else is chosen. */
const scoresOf = (events: Event[], looks: ReadonlyMap<NodeId, Look>, people: ReadonlyMap<NodeId, Person>): Omit<HighlightScores, 'coverage'>[] => {
  const seen = events.map((event) => event.shown.flatMap((item) => looks.get(item.id) ?? []));
  const centres = seen.map((all) => centre(all.map((look) => look.vector)));
  // Each event counts once in what is usual, however many pictures it has.
  const usual = centre(centres.filter((vector) => vector !== undefined));
  const rarity = ranks(centres.map((vector) => vector && usual && 1 - dot(vector, usual)));
  const variety = ranks(seen.map((all, i) => all.length < 2 ? undefined : 1 - mean(all.map((look) => dot(look.vector, centres[i]!)))));
  const eventsAt = new Map([...Map.groupBy(events, (event) => placeOf(event.items))].map(([place, at]) => [place, at.length]));
  return events.map((event, i) => {
    const cast = [...new Set(event.items.flatMap((item) => item.persons))].reduce((sum, id) => sum + (people.get(id)?.weight ?? 0), 0);
    const joys = seen[i].map((look) => look.joy).sort((a, b) => b - a).slice(0, 3);
    const place = placeOf(event.items);
    const starred = event.items.some((item) => item.starred);
    return {
      people: 1 - Math.exp(-cast / 1.5),
      significance: clamp(SIGNIFICANCE[event.kind] + (starred ? 0.3 : 0)),
      rarity: rarity[i],
      joy: joys.length > 0 ? mean(joys) : 0.5,
      variety: variety[i],
      place: place === undefined ? 0 : 1 / eventsAt.get(place)!,
    };
  });
};

/** How many pictures an event is shown by at first: 2 to 4, and more for a trip of many days. */
const shareOf = (event: Event): number => {
  const pictures = event.shown.length;
  const few = pictures < 6 ? 2 : pictures < 15 ? 3 : 4;
  return event.kind === 'trip' ? Math.min(8, few + Math.max(0, event.days.length - 3)) : few;
};

/** The next picture of the event after those `taken`: good, of other people, another day, and unlike them. */
const nextOf = (event: Event, taken: Candidate[], looks: ReadonlyMap<NodeId, Look>, people: ReadonlyMap<NodeId, Person>): Candidate | undefined => {
  const met = new Set(taken.flatMap((item) => item.persons));
  const ids = new Set(taken.map((item) => item.id));
  let best: { item: Candidate; value: number } | undefined;
  for (const item of event.shown) {
    const look = looks.get(item.id);
    if (ids.has(item.id) || look?.sad || (look?.poor ?? 0) >= TOO_POOR) continue;
    const alike = look ? Math.max(0, ...taken.flatMap((other) => looks.has(other.id) ? [dot(look.vector, looks.get(other.id)!.vector)] : [])) : 0;
    if (alike >= SAME_PICTURE) continue;
    const fresh = item.persons.filter((id) => !met.has(id) && people.has(id)).length;
    const near = taken.some((other) => Math.abs(other.at - item.at) < NEAR_MS);
    const sameDay = event.days.length > 1 && taken.length > 0 ? taken.filter((other) => other.day === item.day).length / taken.length : 0;
    const value = worth(item, looks, people) + 0.2 * Math.min(fresh, 2) / 2 - 0.6 * clamp((alike - 0.6) / 0.35) - (near ? 0.4 : 0) - 0.5 * sameDay;
    if (!best || value > best.value) best = { item, value };
  }
  return best?.item;
};

/**
 * The held pictures of `events` and at most `count` more, oldest first, and the events they show. Every
 * starred picture a person did not remove is in while there is room, shared among the events. Then the event worth most, given the months,
 * kinds and days chosen already, is shown by a few pictures, and so on until there is no more room;
 * room left when every event is shown goes to the events in the same order, a picture at a time.
 */
export const pickHighlights = (
  events: Event[],
  looks: ReadonlyMap<NodeId, Look>,
  people: ReadonlyMap<NodeId, Person>,
  count: number,
): { picked: Candidate[]; events: HighlightEvent[] } => {
  const parts = scoresOf(events, looks, people);
  const taken = new Map<Event, Candidate[]>(events.map((event) => [event, []]));
  let room = count;
  const take = (event: Event, item: Candidate): void => {
    taken.get(event)!.push(item);
    room--;
  };

  for (const event of events) taken.get(event)!.push(...event.items.filter((item) => item.held));
  const starred = events.flatMap((event) => event.items.filter((item) => item.starred && !item.held && !item.removed).map((item, turn) => ({ event, item, turn })));
  for (const { event, item } of starred.sort((a, b) => a.turn - b.turn || byTime(a.item, b.item)).slice(0, count)) take(event, item);

  const months = new Map<string, number>();
  const kinds = new Map<HighlightEventKind, number>();
  const covered = new Set<string>();
  const chosen: { event: Event; scores: HighlightScores; score: number }[] = [];
  const waiting = new Set(events.keys());
  while (room > 0 && waiting.size > 0) {
    let best: { index: number; value: number; scores: HighlightScores } | undefined;
    for (const index of waiting) {
      const event = events[index];
      const scores = { ...parts[index], coverage: 1 / (1 + (months.get(event.days[0].slice(0, 7)) ?? 0)) };
      const share = chosen.length > 0 ? (kinds.get(event.kind) ?? 0) / chosen.length : KIND_SHARE[event.kind];
      const value = (scoreOf(scores) + KIND_WEIGHT * (KIND_SHARE[event.kind] - share)) * (event.days.every((day) => covered.has(day)) ? COVERED_DAYS : 1);
      if (!best || value > best.value) best = { index, value, scores };
    }
    const { index, scores } = best!;
    waiting.delete(index);
    const event = events[index];
    const mine = taken.get(event)!;
    for (let left = shareOf(event) - mine.length; left > 0 && room > 0; left--) {
      const next = nextOf(event, mine, looks, people);
      if (!next) break;
      take(event, next);
    }
    if (mine.length === 0) continue;
    chosen.push({ event, scores, score: scoreOf(scores) });
    const month = event.days[0].slice(0, 7);
    months.set(month, (months.get(month) ?? 0) + 1);
    kinds.set(event.kind, (kinds.get(event.kind) ?? 0) + 1);
    for (const day of event.days) covered.add(day);
  }
  // Events shown by held and starred pictures alone, when there was no room for more.
  for (const index of waiting) {
    const scores = { ...parts[index], coverage: 0 };
    if (taken.get(events[index])!.length > 0) chosen.push({ event: events[index], scores, score: scoreOf(scores) });
  }

  for (let open = chosen.map(({ event }) => event); room > 0 && open.length > 0;) {
    open = open.filter((event) => {
      const next = room > 0 ? nextOf(event, taken.get(event)!, looks, people) : undefined;
      if (next) take(event, next);
      return next !== undefined;
    });
  }

  const shown = chosen.map(({ event, scores, score }): HighlightEvent => ({
    title: event.title,
    kind: event.kind,
    from: event.days[0],
    to: event.days.at(-1)!,
    path: pathOf(event),
    ...(event.album ? { album: event.album } : {}),
    score,
    scores,
    of: event.items.length,
    paths: taken.get(event)!.toSorted(byTime).map((item) => item.media.path),
  }));
  return { picked: [...taken.values()].flat().sort(byTime), events: shown.sort((a, b) => a.from.localeCompare(b.from) || a.paths[0].localeCompare(b.paths[0])) };
};

/** An event's score, from 0 to 100. */
const scoreOf = (scores: HighlightScores): number =>
  Math.round((Object.keys(WEIGHTS) as (keyof HighlightScores)[]).reduce((sum, part) => sum + WEIGHTS[part] * scores[part], 0));
