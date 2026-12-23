/**
 * The stacks of a suggested group. Its grid shows a stack as one tile, the front's, and a decision
 * on the group or on a day of it takes the photos folded under the front along. Pure, so it is
 * tested without a page.
 */

type Tile = { path: string; stackCount?: number };
/** A group's member: a stack's folded photo names its front. */
export type StackMember = { path: string; front?: string };

/** Whether any of the tiles stands for a stack. */
export const hasStack = (tiles: readonly Tile[]): boolean => tiles.some((tile) => (tile.stackCount ?? 0) > 1);

/** How many pictures the tiles stand for, each stack counted whole. */
export const fileCount = (tiles: readonly Tile[]): number => tiles.reduce((sum, tile) => sum + Math.max(1, tile.stackCount ?? 1), 0);

/** The photos folded under each stack's front, by the front's path. */
export function foldedByFront(members: readonly StackMember[]): Map<string, string[]> {
  const folded = new Map<string, string[]>();
  for (const { path, front } of members) if (front !== undefined) folded.set(front, [...(folded.get(front) ?? []), path]);
  return folded;
}

/** `paths` in their order, each front followed by the photos folded under it. */
export const withFolded = (paths: readonly string[], folded: ReadonlyMap<string, readonly string[]>): string[] => [
  ...new Set(paths.flatMap((path) => [path, ...(folded.get(path) ?? [])])),
];
