/** The album list read page after page, and the counts of an earlier list put on one without. */
import { assertEquals } from '@std/assert';
import type { AlbumListItem, AlbumListResult } from '@archive/media/api';
import { readAlbums, withKnownCounts } from '../album-list.ts';

const album = (name: string, itemCount?: number): AlbumListItem => ({ name, title: name, path: `/a/${name}`, hasFilesDir: false, itemCount });

Deno.test('readAlbums walks every page, and says when one is not there', async () => {
  const pages: Record<string, AlbumListResult> = {
    "album list '/a' --uncounted": { items: [album('one')], nextCursor: 'one' },
    "album list '/a' --uncounted --cursor='one'": { items: [album('two')], nextCursor: null },
    "album list '/a'": { items: [album('one', 1)], nextCursor: 'one' },
  };
  const read = (command: string) => Promise.resolve(pages[command]);
  assertEquals((await readAlbums(read, '/a', { uncounted: true }))?.map((each) => each.name), ['one', 'two']);
  assertEquals(await readAlbums(read, '/a'), undefined, 'half a list is no list');
});

Deno.test('withKnownCounts fills in the counts an album had, and leaves its own', () => {
  const filled = withKnownCounts([album('one'), album('two', 5), album('new')], [album('one', 3), album('two', 4), album('gone', 9)]);
  assertEquals(filled.map((each) => [each.name, each.itemCount]), [['one', 3], ['two', 5], ['new', undefined]]);
});
