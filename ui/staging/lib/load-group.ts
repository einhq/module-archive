import type { ContainerListing, SearchResponse } from '@ein/api';
import { shq } from '@ein/ui/lib';
import { execCommand, type MediaItem } from '@ein/ui/signals';
import { hasStack } from './group-stacks.ts';
import { itemOf } from './hit-item.ts';

/** Pictures each `search` answers at most. */
const PAGE = 200;

/** Every member of the group at `path`, a stack's folded photos naming their front. Throws when there are too many to list. */
export const loadGroupMembers = async (path: string): Promise<ContainerListing['members']> => {
  const listing = await execCommand<ContainerListing>(`members-album ${shq(path)}`);
  if (listing.truncated) throw new Error('it holds too many pictures to list');
  return listing.members;
};

/** `shown`, the tiles of the group at `path`, and the photos folded under them: `shown` itself when none is a stack. */
export const loadWithFolded = async (path: string, shown: readonly MediaItem[]): Promise<readonly MediaItem[]> => {
  if (!hasStack(shown)) return shown;
  const items = new Map(shown.map((item) => [item.path, item]));
  let cursor: string | null = null;
  do {
    const page: SearchResponse = await execCommand<SearchResponse>(
      `search --under ${shq(path)} --include-stacked --sort time -l ${PAGE}${cursor ? ` --cursor ${shq(cursor)}` : ''}`,
    );
    for (const hit of page.results) if (!items.has(hit.path)) items.set(hit.path, itemOf(hit));
    cursor = page.cursor;
  } while (cursor);
  return [...items.values()];
};
