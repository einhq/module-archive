import { assertEquals } from '@std/assert';
import { type AlbumDetails, dayOf, daysOf, detailCommands, labelCommands, NO_DETAILS } from '../album-details.ts';

const path = '/archive/albums/Lake weekend';
const media = { first: '2019-06-14', last: '2019-06-16' };
const filled: AlbumDetails = { ...NO_DETAILS, start: media.first, end: media.last };

Deno.test('nothing changed sends nothing', () => {
  assertEquals(detailCommands(path, filled, filled, media), []);
  assertEquals(labelCommands(path, ['sailing'], ['sailing']), []);
});

Deno.test('each detail that differs is one album set', () => {
  const to = { ...filled, description: ' By the lake ', start: '2019-06-13', next: { path: '/archive/albums/Summer', title: 'Summer' } };
  assertEquals(detailCommands(path, filled, to, media), [
    `album set '${path}' description 'By the lake'`,
    `album set '${path}' spanStart '2019-06-13'`,
    `album set '${path}' next '/archive/albums/Summer'`,
  ]);
});

Deno.test("an end put back on the media's day, or emptied, is cleared", () => {
  const widened = { ...filled, start: '2019-06-12', end: '2019-06-18' };
  assertEquals(detailCommands(path, widened, { ...widened, start: media.first, end: null }, media), [
    `album set '${path}' spanStart ''`,
    `album set '${path}' spanEnd ''`,
  ]);
});

Deno.test('a span moved later takes its new end first', () => {
  const none = { first: null, last: null };
  const from = { ...NO_DETAILS, start: '2019-06-01', end: '2019-06-03' };
  assertEquals(detailCommands(path, from, { ...from, start: '2019-07-01', end: '2019-07-03' }, none), [
    `album set '${path}' spanEnd '2019-07-03'`,
    `album set '${path}' spanStart '2019-07-01'`,
  ]);
});

Deno.test('labels are added and removed', () => {
  assertEquals(labelCommands(path, ['lake', 'boat'], ['boat', 'summer']), [`label add '${path}' 'summer'`, `label remove '${path}' 'lake'`]);
});

Deno.test('the days of captures leave out those known only to a month', () => {
  assertEquals([dayOf('2004-03'), dayOf('2019-06-14T10:00:00'), dayOf()], [null, '2019-06-14', null]);
  assertEquals(daysOf(['2019-06-16T09:00:00', undefined, '1975', '2019-06-14T10:00:00']), media);
  assertEquals(daysOf([]), { first: null, last: null });
});
