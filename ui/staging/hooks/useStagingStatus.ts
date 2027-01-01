import type { StagingCategoryStatus, StagingList, StagingStatus } from '@archive/staging/api';
import { categoryPath } from '@archive/staging/paths';
import { useCommand } from '@ein/ui/hooks';
import { shq } from '@ein/ui/lib';
import { execCommand, uploadBatchDone, uploadSummaryByTarget } from '@ein/ui/signals';
import { signal } from '@preact/signals-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { preparingBaseline, preparingEta, type PreparingSample, unprepared } from '../lib/overview.ts';

/** While files arrive or are being prepared, a category is counted again this often, as long as the page is in view. */
const POLL_MS = 30_000;

/**
 * The wait before the next count is at least this many times the last one took. A category's
 * counts cost database time in proportion to its files, seconds for a few hundred thousand.
 */
const POLL_COST_FACTOR = 10;

/**
 * After an upload into a category, it is counted again this long after it is done, in ms: a GPX or
 * GEDCOM file uploaded into it is marked by a pipeline (`track-stage`, `gedcom-stage`) as
 * soon as the queue gets to it, and the category's page then says it waits.
 */
const AFTER_UPLOAD_MS = [5_000, 15_000, 30_000, 60_000, 120_000, 300_000];

/** Bumped by whatever changed a staging area from outside the page showing it: a dialog's command. */
const statusStale = signal(0);

/** Every `useStagingList` and `useCategoryStatus` reads again: a category was made, changed or removed, or files moved. */
export const refreshStagingStatus = (): void => {
  statusStale.value++;
};

/** The staging layouts set up in this session, by user; one that failed is asked for again. */
const layouts = new Map<string, Promise<void>>();

/** `user`'s staging area set up once per session (`staging init --layout-only`, which moves nothing). */
const ensureStagingLayout = (user: string): Promise<void> => {
  let ready = layouts.get(user);
  if (!ready) {
    ready = execCommand(`staging init --layout-only --user ${shq(user)}`).then(() => {});
    ready.catch(() => layouts.delete(user));
    layouts.set(user, ready);
  }
  return ready;
};

/** `refetch` run whenever a dialog changed the area (`refreshStagingStatus`). */
const useRefetchWhenStale = (refetch: () => unknown): void => {
  // `subscribe` calls back at once with the value it holds; only a later change is a change.
  useEffect(() => {
    let first = true;
    return statusStale.subscribe(() => {
      if (!first) refetch();
      first = false;
    });
  }, [refetch]);
};

/**
 * `staging status --list` for `user`: their staging area's categories without what each holds,
 * which is there at once however much is staged; set up first when it is not
 * (`initialized: false`). Read again when a dialog changed it (`refreshStagingStatus`).
 */
export function useStagingList(user: string) {
  const list = useCommand<StagingList>(`staging status --list --user ${shq(user)}`);
  const { data, refetch } = list;
  useRefetchWhenStale(refetch);

  useEffect(() => {
    if (data?.initialized !== false) return;
    let current = true;
    ensureStagingLayout(user).then(() => {
      if (current) void refetch();
    }, () => {});
    return () => {
      current = false;
    };
  }, [data?.initialized, user, refetch]);

  return list;
}

type CategoryStatusRead = {
  /** What the category holds; undefined until it is counted. */
  status: StagingCategoryStatus | undefined;
  /** Why it could not be counted, the last time it was asked. */
  error: Error | null;
  /** How long, in ms, its files still being prepared take at the rate they went since this page started watching them. */
  eta: number | undefined;
  /** Count it again. */
  refetch: () => void;
};

/**
 * `staging status <name>` for `user`: what one of their categories holds. Counted again when a
 * dialog changed the area (`refreshStagingStatus`), when an upload into the category is done and a
 * few times in the five minutes after (`AFTER_UPLOAD_MS`), and every 30 s while files are uploading
 * into it or being prepared, or while it could not be counted at all, and the page is in view, less often when
 * a count takes more than a tenth of that.
 */
export function useCategoryStatus(user: string, name: string): CategoryStatusRead {
  const { data, loading, error, refetch } = useCommand<StagingStatus>(`staging status ${shq(name)} --user ${shq(user)}`);
  const status = data?.categories.find((category) => category.name === name);
  const path = categoryPath(user, name);
  useRefetchWhenStale(refetch);

  // A count made only to keep up lets one still going finish, which `refetch` would start over.
  const counting = useRef(loading);
  counting.current = loading;
  const keepUp = useCallback(async () => {
    if (!counting.current) await refetch();
  }, [refetch]);

  useEffect(() => {
    let first = true;
    let timers: number[] = [];
    const unsubscribe = uploadBatchDone.subscribe((batch) => {
      if (!first && batch?.dirs.some((dir) => dir === path || dir.startsWith(`${path}/`))) {
        refetch();
        timers.forEach((timer) => globalThis.clearTimeout(timer));
        timers = AFTER_UPLOAD_MS.map((wait) => globalThis.setTimeout(keepUp, wait));
      }
      first = false;
    });
    return () => {
      unsubscribe();
      timers.forEach((timer) => globalThis.clearTimeout(timer));
    };
  }, [refetch, keepUp, path]);

  // Whether files are on their way into it from this browser; a boolean, so the page
  // renders again when uploads start or end rather than on every progress update.
  const [arriving, setArriving] = useState(false);
  useEffect(() =>
    uploadSummaryByTarget.subscribe((targets) => {
      setArriving(Object.entries(targets).some(([root, counts]) => (root === path || root.startsWith(`${path}/`)) && counts.queued + counts.active > 0));
    }), [path]);

  const failed = status === undefined && error !== null;
  const underWay = arriving || failed || (status !== undefined && unprepared(status.counts) > 0);
  useEffect(() => {
    if (!underWay) return;
    let stopped = false;
    let timer: number | undefined;
    const poll = async () => {
      let wait = POLL_MS;
      if (document.visibilityState === 'visible') {
        const started = performance.now();
        await keepUp();
        wait = Math.max(POLL_MS, POLL_COST_FACTOR * (performance.now() - started));
      }
      if (!stopped) timer = globalThis.setTimeout(poll, wait);
    };
    timer = globalThis.setTimeout(poll, POLL_MS);
    return () => {
      stopped = true;
      globalThis.clearTimeout(timer);
    };
  }, [underWay, keepUp]);

  const baseline = useRef<PreparingSample>(undefined);
  const eta = useMemo(() => {
    if (!status) return undefined;
    const sample = { count: unprepared(status.counts), at: Date.now() };
    baseline.current = preparingBaseline(baseline.current, sample);
    return preparingEta(baseline.current, sample);
  }, [status]);

  return { status, error, eta, refetch };
}
