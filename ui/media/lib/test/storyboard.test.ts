import { assertEquals } from '@std/assert';
import { coverTile, tileTimes } from '../storyboard.ts';

// A three-minute 4:3 film: a tile a second, 182 of them in rows of 12.
const film = { name: 'storyboard-160.avif', sha256: 'ab', interval: 1, count: 182, columns: 12, tileWidth: 160, tileHeight: 120 };

Deno.test('a tile fills a square window by its shorter side, centred', () => {
  // Scaled by a pixel over the window's 120: tile 13 is the second column of the second row.
  const scale = 121 / 120;
  assertEquals(coverTile(film, 13, 120), { width: 12 * 160 * scale, left: (120 - 160 * scale) / 2 - 160 * scale, top: (120 - 120 * scale) / 2 - 120 * scale });
  // A portrait tile is scaled by its width and centred upright.
  const portrait = coverTile({ ...film, tileWidth: 90, tileHeight: 160 }, 0, 89);
  assertEquals(portrait.width, 12 * 90);
  assertEquals(portrait.left, -0.5);
  assertEquals(portrait.top, (89 - 160) / 2);
});

Deno.test('a stretch of the video is the tiles from its start to its end', () => {
  assertEquals(tileTimes(film, 3.2, 6.6), [3, 4, 5, 6, 7]);
  assertEquals(tileTimes(film, 4.1, 4.3), [4]);
  // A turn ending past the sheet stops at its last tile.
  assertEquals(tileTimes(film, 180, 400), [180, 181]);
  assertEquals(tileTimes({ ...film, interval: 30, count: 240 }, 100, 170), [90, 120, 150, 180]);
});
