import type { TakeoutAlbumPage } from '@archive/staging/api';
import { execCommand } from '@ein/ui/signals';
import { useCallback, useEffect, useRef, useState } from 'react';
import { appendRows, type Gone, listCommand, rowOf, stillListed, type TakeoutRow, type TakeoutState } from '../lib/takeout-rows.ts';

type TakeoutAlbums = {
  /** The albums read so far, newest first; null until the first read has answered. */
  rows: TakeoutRow[] | null;
  /** There are more to read. */
  more: boolean;
  loading: boolean;
  error: string | null;
  /** Read the next page. */
  loadMore: () => void;
  /** Read the list again from its start. */
  reload: () => void;
  /** Take albums off the list, at once and until they are given back. */
  leave: (names: readonly string[]) => void;
  /** Albums are to be decided on again: read the list again, with them. */
  back: (names: readonly string[]) => void;
};

/**
 * The albums of the Google Photos exports in the category at `path` that are to be decided on, or
 * those ignored, a page at a time; read while `enabled`. Only the latest read is kept, and one begun
 * before an album left the list does not bring it back.
 */
export function useTakeoutAlbums(path: string, state: TakeoutState, enabled = true): TakeoutAlbums {
  const [rows, setRows] = useState<TakeoutRow[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(enabled);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef<AbortController | null>(null);
  const reads = useRef(0);
  const gone = useRef<Gone>(new Map());
  const held = useRef(0);
  held.current = rows?.length ?? 0;

  const read = useCallback(async (after: string | null) => {
    latest.current?.abort();
    const run = new AbortController();
    latest.current = run;
    const number = ++reads.current;
    setLoading(true);
    setError(null);
    try {
      const page = await execCommand<TakeoutAlbumPage>(listCommand(path, state, after, held.current), { signal: run.signal });
      if (run !== latest.current) return;
      const listed = stillListed(page.albums.map(rowOf), gone.current, number);
      setRows((before) => after === null ? listed : appendRows(before ?? [], listed));
      setCursor(page.cursor);
    } catch (err) {
      if (run === latest.current) setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (run === latest.current) setLoading(false);
    }
  }, [path, state]);

  useEffect(() => {
    if (!enabled) return;
    void read(null);
    return () => {
      latest.current?.abort();
      latest.current = null;
    };
  }, [enabled, read]);

  const reload = useCallback(() => void read(null), [read]);
  const loadMore = useCallback(() => {
    if (cursor !== null) void read(cursor);
  }, [cursor, read]);
  const leave = useCallback((names: readonly string[]) => {
    gone.current = new Map([...gone.current, ...names.map((name) => [name, reads.current] as const)]);
    setRows((before) => before && before.filter((row) => !names.includes(row.name)));
  }, []);
  const back = useCallback((names: readonly string[]) => {
    gone.current = new Map([...gone.current].filter(([name]) => !names.includes(name)));
    void read(null);
  }, [read]);

  return { rows, more: cursor !== null, loading, error, loadMore, reload, leave, back };
}
