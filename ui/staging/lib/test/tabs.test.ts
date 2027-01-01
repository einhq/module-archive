import { assertEquals } from '@std/assert';
import { filesRoute } from '../folders.ts';
import { tabOf } from '../tabs.ts';

const on = (route: string) => tabOf(new URLSearchParams(route.split('?')[1]));

Deno.test('a category opens on Sort, and on the tab its URL names', () => {
  assertEquals(on('/staging?c=scans'), 'sort');
  assertEquals(on('/staging?c=scans&tab=done'), 'done');
  assertEquals(on('/staging?c=scans&tab=nothing'), 'sort');
  assertEquals(on(filesRoute('scans')), 'files');
});

Deno.test('a URL that says only which folder or view is the Files tab, and one that names a tab is that one all the same', () => {
  assertEquals(on('/staging?c=scans&dir=box-3'), 'files');
  assertEquals(on('/staging?c=scans&view=nodes'), 'files');
  assertEquals(on('/staging?c=scans&dir=box-3&tab=sort'), 'sort');
});
