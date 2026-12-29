/** Reading the whole of an album list, which `album list` gives in pages. */

import { shq } from '@ein/ui/lib';
import type { AlbumListItem, AlbumListResult } from '@archive/media/api';

/**
 * Every album under `rootPath`, page after page as `read` answers each command, or undefined when
 * it has no answer to one of them. `uncounted` leaves out how many each holds, which is quicker.
 */
export async function readAlbums(
  read: (command: string) => Promise<AlbumListResult | undefined>,
  rootPath: string,
  { uncounted = false }: { uncounted?: boolean } = {},
): Promise<AlbumListItem[] | undefined> {
  const albums: AlbumListItem[] = [];
  let cursor: string | null = null;
  do {
    const page: AlbumListResult | undefined = await read(
      `album list ${shq(rootPath)}${uncounted ? ' --uncounted' : ''}${cursor === null ? '' : ` --cursor=${shq(cursor)}`}`,
    );
    if (!page) return undefined;
    albums.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor !== null);
  return albums;
}

/** `albums` with the counts `known` has of them, for those that say none. */
export function withKnownCounts(albums: readonly AlbumListItem[], known: readonly AlbumListItem[]): AlbumListItem[] {
  const counts = new Map(known.map((album) => [album.path, album.itemCount]));
  return albums.map((album) => ({ ...album, itemCount: album.itemCount ?? counts.get(album.path) }));
}
