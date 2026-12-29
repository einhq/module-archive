import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * What a tab lists to decide on: read once, and again each time `version` is another or `again` is
 * called, while what is held stays on screen. `merge` puts what was read in the place of what is
 * held. Only the latest read counts.
 */
export function useDecisionList<T>(read: (signal: AbortSignal) => Promise<T>, merge: (held: T, now: T) => T, version: number): {
  list: T | null;
  error: string | null;
  again: () => void;
} {
  const [list, setList] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [asked, setAsked] = useState(0);
  const latestMerge = useRef(merge);
  latestMerge.current = merge;

  useEffect(() => {
    const run = new AbortController();
    read(run.signal)
      .then((now) => {
        if (run.signal.aborted) return;
        setError(null);
        setList((held) => held === null ? now : latestMerge.current(held, now));
      })
      .catch((err) => {
        if (!run.signal.aborted) setError(err instanceof Error ? err.message : String(err));
      });
    return () => run.abort();
  }, [read, version, asked]);

  return { list, error, again: useCallback(() => setAsked((times) => times + 1), []) };
}
