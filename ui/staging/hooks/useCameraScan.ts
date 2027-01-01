import type { FolderScanResult } from '@archive/camera/api';
import type { StagingCategoryStatus } from '@archive/staging/api';
import { shq } from '@ein/ui/lib';
import { execCommand } from '@ein/ui/signals';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { unprepared } from '../lib/overview.ts';
import { afterScan, type Answered, leftOf, withAnswered, withoutAnswered } from '../lib/camera-rows.ts';

/** How long the category's count must stand still before the pictures are read again. */
const SETTLE_MS = 1_500;

type CameraScan = {
  /** What is left to ask about; null until the first scan has answered. */
  left: Pick<FolderScanResult, 'proposals' | 'unnamed'> | null;
  /** Why the pictures could not be read. */
  error: string | null;
  /** Read them again. */
  read: () => void;
  /** Take files off the list, answered for; with `writing`, while that is still being written, and they come back if it fails. */
  leave: (paths: string[], writing?: Promise<unknown>) => void;
  /** Ask about files again. */
  back: (paths: string[]) => void;
};

/**
 * A category's pictures and videos that no camera is linked to (`camera-scan --within`), less those
 * just answered for: they leave at once, and stay away until a scan begun after the answer was
 * written has them right. Read again as the category's count of them changes, once it stands still,
 * so that answering row after row does not start a scan per row; not while files are still to be
 * prepared, when it changes all the time.
 */
export function useCameraScan(category: StagingCategoryStatus): CameraScan {
  const { path } = category;
  const { noCamera } = category.counts;
  const preparing = unprepared(category.counts) > 0;
  const [found, setFound] = useState<FolderScanResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [answered, setAnswered] = useState<Answered>(() => new Map());
  const scans = useRef(0);
  const latest = useRef<AbortController | null>(null);
  const count = useRef(noCamera);
  const counted = useRef(noCamera);
  counted.current = noCamera;

  const read = useCallback(() => {
    latest.current?.abort();
    const run = new AbortController();
    latest.current = run;
    count.current = counted.current;
    const scan = ++scans.current;
    execCommand<FolderScanResult>(`camera-scan --within ${shq(path)}`, { signal: run.signal }).then((answer) => {
      if (run !== latest.current) return;
      setFound(answer);
      setError(null);
      setAnswered((before) => afterScan(before, scan));
    }, (err) => {
      if (run === latest.current) setError(err instanceof Error ? err.message : String(err));
    });
  }, [path]);

  useEffect(() => {
    read();
    return () => {
      latest.current?.abort();
      latest.current = null;
    };
  }, [read]);

  useEffect(() => {
    if (preparing || count.current === noCamera) return;
    const timer = setTimeout(read, SETTLE_MS);
    return () => clearTimeout(timer);
  }, [preparing, noCamera, read]);

  const back = useCallback((paths: string[]) => {
    setAnswered((before) => withoutAnswered(before, paths));
    read();
  }, [read]);

  const leave = useCallback((paths: string[], writing?: Promise<unknown>) => {
    const written = () => {
      const next = scans.current + 1;
      setAnswered((before) => withAnswered(before, paths, next));
    };
    if (!writing) return written();
    setAnswered((before) => withAnswered(before, paths, Infinity));
    writing.then(written, () => back(paths));
  }, [back]);

  const left = useMemo(() => found && leftOf(found, answered), [found, answered]);
  return { left, error, read, leave, back };
}
