import { execCommand, keptAnswer } from '@ein/ui/signals';
import { useEffect, useState } from 'react';
import { ALBUMS_ROOT } from '@archive/paths';
import type { AlbumListItem, AlbumListResult } from '@archive/media/api';
import { readAlbums, withKnownCounts } from '../lib/album-list.ts';

type UseAlbumsResult = {
  albums: AlbumListItem[];
  /** There is no list to show yet. */
  loading: boolean;
  error: Error | null;
};

const byTitle = (albums: AlbumListItem[]) => albums.toSorted((a, b) => a.title.localeCompare(b.title));

/**
 * The albums under a media root, by title. The server returns compact pages in its
 * own name order, so the order is set here once every page is in.
 *
 * Counting what every album holds takes the server a second or more, so the list comes before its
 * counts: first as this device kept it from the last visit, then as it is now with the counts
 * known from then, and then counted.
 */
export function useAlbums(rootPath: string = ALBUMS_ROOT): UseAlbumsResult {
  const [albums, setAlbums] = useState<AlbumListItem[] | undefined>(undefined);
  const [error, setError] = useState<Error | null>(null);

  useEffect(() => {
    let gone = false;
    let answered = false;
    setAlbums(undefined);
    setError(null);

    const kept = readAlbums((command) => keptAnswer<AlbumListResult>(command), rootPath).catch(() => undefined);
    void kept.then((list) => {
      if (list && !gone && !answered) setAlbums(byTitle(list));
    });

    void (async () => {
      const ask = (command: string) => execCommand<AlbumListResult>(command);
      try {
        const listed = await readAlbums(ask, rootPath, { uncounted: true }) ?? [];
        const known = await kept ?? [];
        if (gone) return;
        answered = true;
        setAlbums(byTitle(withKnownCounts(listed, known)));

        const counted = await readAlbums(ask, rootPath) ?? [];
        if (!gone) setAlbums(byTitle(counted));
      } catch (err) {
        // The list that is up stays, without its counts.
        if (!gone && !answered) setError(err instanceof Error ? err : new Error(String(err)));
      }
    })();

    return () => {
      gone = true;
    };
  }, [rootPath]);

  return { albums: albums ?? [], loading: albums === undefined && error === null, error };
}
