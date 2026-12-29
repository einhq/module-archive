/**
 * What the People page starts with, from its one listing: the reader's family, the birthdays coming
 * up, and the others by when they were born.
 */

import type { PersonListEntry } from '@archive/people/api';

const DAY = 86_400_000;
/** How far ahead a birthday is coming up, and how many of them are shown. */
const AHEAD = 45;
const BIRTHDAYS = 16;
/** Past this, someone whose death nobody wrote down is not taken to have a birthday. */
const OLDEST = 100;
/** The most of one generation on its shelf. */
const OF_GENERATION = 80;

const GENERATIONS = [
  { title: 'Born before 1940', from: 0, to: 1940 },
  { title: 'Born 1940 to 1969', from: 1940, to: 1970 },
  { title: 'Born since 1970', from: 1970, to: Infinity },
];

export type Birthday = { person: PersonListEntry; /** The day it falls on, `YYYY-MM-DD`. */ date: string; daysAway: number; years: number };
type Generation = { title: string; people: PersonListEntry[]; total: number };

/** The birthday of a `YYYY-MM-DD` in a year; undefined for 29 February in a year without one. */
const inYear = (born: string, year: number): string | undefined => {
  const date = `${year}${born.slice(4)}`;
  const time = Date.parse(date);
  return !Number.isNaN(time) && new Date(time).toISOString().startsWith(date) ? date : undefined;
};

/** Whose birthday comes next, the nearest first: the living who are in the reader's family or have a portrait, and whose day is known. */
export const comingBirthdays = (people: readonly PersonListEntry[], today: string): Birthday[] => {
  const year = Number(today.slice(0, 4));
  return people.flatMap((person): Birthday[] => {
    const { born, bornQualifier, died, cover, relation } = person;
    if (born?.length !== 10 || bornQualifier || died || !(cover || relation)) return [];
    const date = [year, year + 1].map((year) => inYear(born, year)).find((date) => date && date >= today);
    if (!date) return [];
    const daysAway = Math.round((Date.parse(date) - Date.parse(today)) / DAY);
    const years = Number(date.slice(0, 4)) - Number(born.slice(0, 4));
    return daysAway <= AHEAD && years > 0 && years <= OLDEST ? [{ person, date, daysAway, years }] : [];
  }).toSorted((a, b) => a.daysAway - b.daysAway || b.years - a.years).slice(0, BIRTHDAYS);
};

/** Those outside the reader's family who have a portrait, by when they were born, the eldest first. */
export const generations = (people: readonly PersonListEntry[]): Generation[] => {
  const others = people.filter((person) => person.cover && person.born && !person.relation).toSorted((a, b) => a.born!.localeCompare(b.born!));
  return GENERATIONS.map(({ title, from, to }) => {
    const of = others.filter((person) => {
      const year = Number(person.born!.slice(0, 4));
      return year >= from && year < to;
    });
    return { title, people: of.slice(0, OF_GENERATION), total: of.length };
  }).filter((generation) => generation.total > 0);
};
