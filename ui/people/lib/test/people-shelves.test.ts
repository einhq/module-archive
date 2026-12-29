import type { PersonListEntry } from '@archive/people/api';
import { assertEquals } from '@std/assert';
import { comingBirthdays, generations } from '../people-shelves.ts';

const person = (id: string, born?: string, rest: Partial<PersonListEntry> = {}): PersonListEntry => ({ id, path: `/people/${id}`, name: id, born, cover: '/a.jpg', ...rest });

const TODAY = '2026-12-28';
const names = (people: PersonListEntry[], today = TODAY) => comingBirthdays(people, today).map(({ person, date, daysAway, years }) => [person.id, date, daysAway, years]);

Deno.test('birthdays come nearest first, over New Year too', () => {
  assertEquals(names([person('January', '1944-01-04'), person('today', '2016-12-28'), person('July', '1980-07-01'), person('December', '1990-12-30')]), [
    ['today', '2026-12-28', 0, 10],
    ['December', '2026-12-30', 2, 36],
    ['January', '2027-01-04', 7, 83],
  ]);
});

Deno.test('a birthday needs an exact day, someone living, and a portrait or a place in the family', () => {
  assertEquals(
    names([
      person('month only', '1950-01'),
      person('about then', '1950-01-02', { bornQualifier: 'about' }),
      person('dead', '1950-01-02', { died: '2001' }),
      person('long ago', '1880-01-02'),
      person('unborn', '2027-01-02'),
      person('no portrait', '1950-01-02', { cover: undefined }),
      person('sister', '1950-01-02', { cover: undefined, relation: 'sister' }),
    ]),
    [['sister', '2027-01-02', 5, 77]],
  );
});

Deno.test('29 February comes round in a leap year alone', () => {
  assertEquals(names([person('leap', '2000-02-29')], '2027-02-01'), []);
  assertEquals(names([person('leap', '2000-02-29')], '2028-02-01'), [['leap', '2028-02-29', 28, 28]]);
});

Deno.test('those with a portrait by when they were born, the eldest first, the family left out', () => {
  const people = [
    person('1969', '1969-12-31'),
    person('1940', '1940'),
    person('1895', '1895-05'),
    person('mother', '1950', { relation: 'mother' }),
    person('no date'),
    person('no portrait', '1950', { cover: undefined }),
  ];
  assertEquals(generations(people).map(({ title, people, total }) => [title, people.map((person) => person.id), total]), [
    ['Born before 1940', ['1895'], 1],
    ['Born 1940 to 1969', ['1940', '1969'], 2],
  ]);
  const many = Array.from({ length: 90 }, (_, at) => person(String(at), '1980'));
  assertEquals(generations(many).map(({ title, people, total }) => [title, people.length, total]), [['Born since 1970', 80, 90]]);
});
