import type { CameraListEntry } from '@archive/camera/api';
import { assertEquals } from '@std/assert';
import { cameraShelves, cameraYears, makerOf } from '../camera-shelves.ts';

const camera = (name: string, files?: number, lastYear?: number, make?: string): CameraListEntry => ({
  id: name,
  path: `/cameras/${name}`,
  name,
  make,
  files,
  firstYear: lastYear && 2000,
  lastYear,
  ownership: { mode: 0o755, uid: 0, gid: 0 },
});

Deno.test('the most used cameras come first, then those used of late, then each maker with most of them', () => {
  const shelves = cameraShelves([
    camera('Nikon D70', 900, 2008, 'NIKON CORPORATION'),
    camera('Nikon D7000', 1200, 2021, 'NIKON CORPORATION'),
    camera('Pixel 9', 40, 2026, 'Google'),
    camera('Unused', 0),
    camera('Not counted'),
  ], 2026);
  assertEquals(shelves.map(({ title, cameras, total }) => [title, cameras.map(({ name }) => name), total]), [
    ['Most used', ['Nikon D7000', 'Nikon D70', 'Pixel 9'], undefined],
    ['Used since 2020', ['Pixel 9', 'Nikon D7000'], undefined],
    ['Nikon', ['Nikon D7000', 'Nikon D70'], 2],
    ['Google', ['Pixel 9'], 1],
  ]);
  assertEquals(cameraShelves([camera('Unused', 0)], 2026), []);
  assertEquals([2027, 2028].map((year) => cameraShelves([camera('Phone', 1, 2030)], year)[1].title), ['Used since 2020', 'Used since 2025']);
});

Deno.test('a maker is the first word of what the camera says, written as a name', () => {
  assertEquals(['NIKON CORPORATION', 'Canon', 'HTC', 'OLYMPUS IMAGING CORP.'].map((make) => makerOf({ make, name: 'x' })), ['Nikon', 'Canon', 'HTC', 'Olympus']);
  assertEquals(makerOf({ name: 'Sony DSC-P73' }), 'Sony');
});

Deno.test('the years a camera was used in', () => {
  assertEquals([{ firstYear: 2009, lastYear: 2014 }, { firstYear: 2012, lastYear: 2012 }, {}].map(cameraYears), ['2009–2014', '2012', undefined]);
});
