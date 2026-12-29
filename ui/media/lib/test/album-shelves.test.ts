import type { AlbumListItem } from '@archive/media/api';
import { assertEquals } from '@std/assert';
import { albumShelves, labelTitle } from '../album-shelves.ts';

const album = (name: string, timeStart?: string, rest: Partial<AlbumListItem> = {}): AlbumListItem => ({
  name,
  title: name,
  path: `/albums/${name}`,
  hasFilesDir: false,
  itemCount: 10,
  timeStart,
  ...rest,
});

const NOW = new Date(2026, 11, 28);
const shelf = (albums: AlbumListItem[], title: string, now = NOW) => albumShelves(albums, now).find((shelf) => shelf.title === title)?.albums.map(({ name }) => name);

Deno.test('the newest albums stand first, the undated after them', () => {
  assertEquals(shelf([album('old', '1998-05-01'), album('undated'), album('new', '2026-12-24')], 'Newest'), ['new', 'old', 'undated']);
});

Deno.test('this time of the year is the largest short album of each year before, around this day', () => {
  const albums = [
    album('this Christmas', '2026-12-24'),
    album('Christmas 2020', '2020-12-24T18:00:00', { itemCount: 5 }),
    album('Boxing Day 2020', '2020-12-26', { itemCount: 40 }),
    album('New Year 2016', '2016-01-02'),
    album('a winter abroad', '2012-12-28', { timeEnd: '2013-02-01' }),
    album('autumn 2010', '2010-10-01'),
    album('only a month', '2009-12'),
    album('Lucia', '2008-12-13'),
  ];
  assertEquals(shelf(albums, 'This time of year'), ['Boxing Day 2020', 'New Year 2016']);
  assertEquals(shelf(albums, 'This time of year', new Date(2026, 0, 3)), ['New Year 2016'], 'the days around New Year are near each other');
  assertEquals(shelf(albums, 'This time of year', new Date(2026, 6, 1)), undefined, 'no shelf without one');
});

Deno.test('a label many albums carry has a shelf of them, the most carried first', () => {
  const labelled = (label: string, count: number) => Array.from({ length: count }, (_, at) => album(`${label}-${at}`, `20${10 + at}-05-01`, { labels: [label] }));
  const shelves = albumShelves([...labelled('sailing', 5), ...labelled('summer_house', 25), ...labelled('once', 3)], NOW).slice(1);
  assertEquals(shelves.map(({ title, label, total, albums }) => [title, label, total, albums.length]), [['Summer house', 'summer_house', 25, 20], [
    'Sailing',
    'sailing',
    5,
    5,
  ]]);
  assertEquals(shelves[1].albums[0].name, 'sailing-4', 'its newest first');
});

Deno.test('a label reads as a title', () => {
  assertEquals(labelTitle('årets_bok'), 'Årets bok');
});
