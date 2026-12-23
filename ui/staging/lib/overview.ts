import type { StagingCategoryStatus, StagingFileCounts } from '@archive/staging/api';
import type { UploadCounts } from '@ein/ui/lib';

/**
 * What the overview and the progress strip say about a category, from its `staging status`
 * counts. Pure, so the numbers the bars draw are tested without a page.
 */

export type CategorySegmentKey = 'preparing' | 'ready' | 'undated' | 'other';

/** One part of a category's bar: what it is, what it is called, how many files. */
type CategorySegment = { key: CategorySegmentKey; label: string; value: number };

/**
 * A category's staged originals split into the parts its bar draws, in order: media whose metadata
 * is still being read, media read and ready to sort, media read without a capture time, and files
 * that are not media. Together they are every staged original but an empty media file and a
 * deferred exact copy, which are never read.
 */
export const categorySegments = (counts: StagingFileCounts): CategorySegment[] => [
  { key: 'preparing', label: 'Being prepared', value: counts.indexing },
  { key: 'ready', label: 'To sort', value: Math.max(0, counts.indexed - counts.undated) },
  { key: 'undated', label: 'Needs a date', value: counts.undated },
  { key: 'other', label: 'Other files', value: counts.other },
];

/** Every staged original a category holds, media or not. */
export const heldFiles = (counts: StagingFileCounts): number => counts.files + counts.other;

/**
 * Where a category's newest files are on their way in: `arriving`, the files of the uploads into
 * it under way (`done` of `of`), absent when none are; `preparing`, its media whose metadata is
 * still being read; `grouping`, its media read but not yet in a group, which the organizer's next
 * run puts in one (it puts every read file in exactly one).
 */
export type CategoryStages = { arriving?: { done: number; of: number }; preparing: number; grouping: number };

/** A category's `CategoryStages`, from its status and the uploads into it (`uploadsUnder` its path). */
export const categoryStages = (category: Pick<StagingCategoryStatus, 'counts' | 'organizer'>, uploads: UploadCounts | undefined): CategoryStages => {
  const waiting = uploads ? uploads.queued + uploads.active : 0;
  return {
    ...(uploads && waiting > 0 ? { arriving: { done: uploads.done, of: uploads.done + waiting } } : {}),
    preparing: category.counts.indexing,
    grouping: Math.max(0, category.counts.indexed - (category.organizer?.members ?? 0)),
  };
};

/** Whether anything is on its way in. */
export const stagesUnderWay = (stages: CategoryStages): boolean => stages.arriving !== undefined || stages.preparing > 0 || stages.grouping > 0;

/** How many files were still being prepared at a moment (`at`, in ms). */
export type PreparingSample = { count: number; at: number };

/**
 * The sample the rate of preparing is measured from, given the one held and a new one: the held
 * one while the count only falls, the new one when there was none or the count rose (files
 * arrived, so the run starts again).
 */
export const preparingBaseline = (held: PreparingSample | undefined, next: PreparingSample): PreparingSample =>
  held === undefined || next.count > held.count || next.at < held.at ? next : held;

/**
 * How long, in ms, the files still being prepared take at the rate they went since `baseline`;
 * undefined when nothing is left, or nothing has gone yet to measure a rate by.
 */
export const preparingEta = (baseline: PreparingSample | undefined, now: PreparingSample): number | undefined => {
  if (!baseline || now.count <= 0) return undefined;
  const done = baseline.count - now.count;
  const elapsed = now.at - baseline.at;
  if (done <= 0 || elapsed <= 0) return undefined;
  return now.count * (elapsed / done);
};
