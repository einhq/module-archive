import type { MediaItem } from '@ein/ui/signals';
import { assertEquals } from '@std/assert';
import { withItemBack, withoutItem } from '../lightbox-list.ts';

const items = (names: string) => [...names].map((name) => ({ id: name, path: `/a/${name}` }) as MediaItem);
const names = (list: MediaItem[]) => list.map((item) => item.id).join('');
const without = (list: string, index: number, name: string) => {
  const place = withoutItem({ list: items(list), index }, `/a/${name}`);
  return [names(place.list), place.index];
};
const back = (list: string, original: string, name: string) => {
  const place = withItemBack(items(list), items(original), items(name)[0]);
  return place && [names(place.list), place.index];
};

Deno.test('taking out the file shown goes on to the next, and from the last to the one before', () => {
  assertEquals(without('abc', 1, 'b'), ['ac', 1]);
  assertEquals(without('abc', 2, 'c'), ['ab', 1]);
  assertEquals(without('a', 0, 'a'), ['', -1]);
});

Deno.test('taking out another file stays on the one shown', () => {
  assertEquals(without('abc', 2, 'a'), ['bc', 1]);
  assertEquals(without('abc', 0, 'c'), ['ab', 0]);
  assertEquals(without('abc', 1, 'x'), ['abc', 1]);
});

Deno.test('a file put back stands where it stood and is shown', () => {
  assertEquals(back('acd', 'abcd', 'b'), ['abcd', 1]);
  assertEquals(back('bcd', 'abcd', 'a'), ['abcd', 0]);
  assertEquals(back('abc', 'abcd', 'd'), ['abcd', 3]);
});

Deno.test('a file put back finds its place among others taken out or loaded since', () => {
  assertEquals(back('ad', 'abcd', 'c'), ['acd', 1]);
  assertEquals(back('acde', 'abc', 'b'), ['abcde', 1]);
});

Deno.test('a file is not put into a list that has it or that it did not come from', () => {
  assertEquals(back('abc', 'abc', 'b'), null);
  assertEquals(back('xyz', 'abc', 'b'), null);
});
