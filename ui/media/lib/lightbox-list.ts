import type { MediaItem } from '@ein/ui/signals';

/** The list the lightbox walks and where in it it is; index -1 when nothing is left. */
export type LightboxPlace = { list: MediaItem[]; index: number };

/**
 * `list` without the file at `path`. Showing that file, the lightbox goes on to the one after it,
 * or to the one before when it was the last; showing another, it stays on that one.
 */
export function withoutItem({ list, index }: LightboxPlace, path: string): LightboxPlace {
  const at = list.findIndex((item) => item.path === path);
  if (at < 0) return { list, index };
  const rest = list.filter((item) => item.path !== path);
  return { list: rest, index: Math.min(at < index ? index - 1 : index, rest.length - 1) };
}

/**
 * `list` with `item` where it stood in `original`, and shown. Null when it is not the list the
 * item was taken from, which shares no file with it, or has it already.
 */
export function withItemBack(list: MediaItem[], original: MediaItem[], item: MediaItem): LightboxPlace | null {
  if (list.some((each) => each.path === item.path)) return null;
  const order = new Map(original.map((each, at) => [each.path, at]));
  if (!list.some((each) => order.has(each.path))) return null;
  const from = order.get(item.path) ?? original.length;
  const index = list.findLastIndex((each) => (order.get(each.path) ?? Infinity) < from) + 1;
  return { list: list.toSpliced(index, 0, item), index };
}
