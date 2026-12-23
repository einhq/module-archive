/** How the Sort tab's cameras card names the pictures that name no camera. */
import { assertEquals, assertNotEquals } from '@std/assert';
import { unnamedKey, unnamedLabel } from '../camera-rows.ts';

const CATEGORY = '/home/anna/staging/files/inbox';

Deno.test('a group is named by its folder below the category, an upload folder by its day', () => {
  const label = (folder: string) => unnamedLabel(CATEGORY, { folder, paths: [] }).folder;
  assertEquals(label(CATEGORY), 'The category itself');
  assertEquals(label(`${CATEGORY}/1975/summer`), '1975 / summer');
  assertEquals(label(`${CATEGORY}/upload-2026-10-16`), 'Uploaded 2026-10-16');
  assertEquals(label(`${CATEGORY}/upload-2026-10-16/trip`), 'Uploaded 2026-10-16 / trip');
});

Deno.test('one folder with two sources is two groups, each saying where it came from', () => {
  const messaging = { folder: CATEGORY, source: 'messaging' as const, paths: [] };
  assertEquals(unnamedLabel(CATEGORY, messaging).source, 'from a messenger');
  assertEquals(unnamedLabel(CATEGORY, { folder: CATEGORY, paths: [] }).source, undefined);
  assertNotEquals(unnamedKey(messaging), unnamedKey({ folder: CATEGORY, paths: [] }));
});
