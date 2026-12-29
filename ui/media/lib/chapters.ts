/** Where a chapter can start when a video's chapters are set by hand. Pure, so it is tested without a browser. */

/** How close two chapter starts may be set, a little over what `file-set-chapters` takes for one cut. */
const MIN_CHAPTER = 0.6;

/** Whether a chapter can start at `seconds`: inside the video, and clear of the others. */
export const canStartChapter = (starts: number[], duration: number, seconds: number): boolean =>
  seconds >= MIN_CHAPTER && seconds <= duration - MIN_CHAPTER && starts.every((start) => Math.abs(start - seconds) >= MIN_CHAPTER);

/**
 * Where the start of chapter `index` goes when moved toward `seconds`: held between its neighbours,
 * which it never passes, and never the other way from `seconds`. Null when it has nowhere else to
 * be, as the first chapter's never has.
 */
export const movedStart = (starts: number[], duration: number, index: number, seconds: number): number | null => {
  if (index <= 0 || index >= starts.length) return null;
  const low = starts[index - 1] + MIN_CHAPTER;
  const high = (starts[index + 1] ?? duration) - MIN_CHAPTER;
  if (high < low) return null;
  const to = Math.round(Math.min(Math.max(seconds, low), high) * 1000) / 1000;
  // Neighbours set closer than `MIN_CHAPTER` would otherwise push it away from where it was sent.
  return Math.abs(to - starts[index]) < 0.05 || (to - starts[index]) * (seconds - starts[index]) < 0 ? null : to;
};
