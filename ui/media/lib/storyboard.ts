/** A stretch of a video as pictures from its storyboard sheet. Pure, so it is tested without a browser. */
import type { Storyboard } from '@media/api';
import { storyboardTile } from '@ein/ui/lib';

/**
 * Where the whole sheet goes, as an image under a square window `size` pixels wide, for the tile
 * at `seconds` to fill the window: scaled by its shorter side, centred, its neighbours outside.
 * A pixel over the window's size keeps a neighbour's edge from showing through the rounding.
 */
export const coverTile = (sheet: Storyboard, seconds: number, size: number): { width: number; left: number; top: number } => {
  const scale = (size + 1) / Math.min(sheet.tileWidth, sheet.tileHeight);
  const { x, y } = storyboardTile(sheet, seconds);
  return {
    width: sheet.columns * sheet.tileWidth * scale,
    left: (size - sheet.tileWidth * scale) / 2 - x * scale,
    top: (size - sheet.tileHeight * scale) / 2 - y * scale,
  };
};

/** One time for each tile from `start` to `end`, in order: the frames a stretch of the video shows. */
export const tileTimes = (sheet: Storyboard, start: number, end: number): number[] => {
  const first = storyboardTile(sheet, start).index;
  const last = storyboardTile(sheet, Math.max(start, end)).index;
  return Array.from({ length: last - first + 1 }, (_, i) => (first + i) * sheet.interval);
};
