/**
 * When two media files are the same picture or recording in other bytes — scaled down, or
 * compressed again by a messenger or a photo service — and when they are not, however alike they
 * look: two shots of one scene, an edit, an animation made of the photo. Pure: the near check
 * (`@archive/staging/duplicates`) hands in what it read.
 *
 * A picture's likeness is the cosine of the two files' SSCD fingerprints (`sscd-image`), a
 * descriptor trained for copy detection. Of 30 public pictures, every copy at 960 pixels or more
 * scored above `NEAR.image`, and 28 of 30 at 640; most crops and all but one in black and white
 * scored below it. Thumbnails of 320 pixels mostly do too, and are not found. Likeness alone does
 * not make a look-alike, as the next frame of a burst and an edit of the colours score as high as a
 * copy does. So two pictures as alike as that are one only when:
 *
 * - neither is a camera RAW, which is the negative of its picture and no version to choose between: it is
 *   filed under the picture instead (`@archive/media/raw-pairs`);
 * - they have one shape, and neither is an edit of the other: by its name (`isEditOf`), or, at one
 *   size, by the program that wrote it;
 * - neither moves, or both do, with as many frames;
 * - no clock says they were taken at two moments: two readings of one kind a second or more apart,
 *   or in one second with fractions of it that differ;
 * - something says one is a version of the other: it has fewer pixels, it lost its capture time, as
 *   what a messenger sends does, or both are one capture (`oneCapture`). Two files of one size, each
 *   timed, with nothing to say they are one capture are two shots.
 *
 * The clock compared is the camera's own reading in each file's metadata, whatever source its
 * capture time was resolved from: a Takeout's instant or a GPS fix can decide the time of one copy
 * and not the other's. Two readings written alike (both with one offset, or both without) are
 * compared as they are. Otherwise the times are a second apart only when both the readings and the
 * instants are, as one reading can be made into two instants by two guesses of its time zone.
 *
 * A video is alike another when most of its keyframes (`NEAR.keyframeShare`) each have a keyframe
 * of the other at `NEAR.video` or above, and the two last as long, give or take
 * `NEAR.durationSeconds` or `NEAR.durationShare`. A recording is alike another when their
 * chromaprints, aligned, are at least `NEAR.audio` alike (`@media/chromaprint`) and they
 * last as long. Neither is alike another timed a second or more apart by one kind of clock.
 */
import { isRawExtension, isRawMimetype } from '@ein/client';
import { editedStem } from '@archive/media/takeout';

/** The constants of the rules. */
export const NEAR = {
  /** Picture fingerprints at least this alike can be one picture. */
  image: 0.95,
  /** Two pictures are of one shape when their proportions differ by at most this share: rounding, not a crop. */
  shapeShare: 0.02,
  /** A picture has fewer pixels than another when it has at least this share fewer. */
  pixelShare: 0.01,
  /** A video keyframe at least this alike to one of the other video's matches it. */
  video: 0.80,
  /** Recordings whose aligned chromaprints are at least this alike are one recording. */
  audio: 0.70,
  /** The share of a video's keyframes that must match. */
  keyframeShare: 0.75,
  /** Look-alikes are resolved in bulk only when at least this alike, whatever kind of file they are. */
  bulkScore: 0.95,
  /** Capture times this many seconds apart or more, from one kind of clock, are two shots. */
  momentSeconds: 1,
  /** Two videos' lengths may differ by this many seconds, or by this share of the longer, whichever is more. */
  durationSeconds: 1,
  durationShare: 0.02,
  /** A file that looks like this many others or more is a hub, alike to none. */
  hub: 30,
  /**
   * Fingerprints asked of the index per print: more than a hub's, because the index's walk is
   * approximate and a wider one passes over fewer copies.
   */
  candidates: 100,
  /** Look-alikes a finding keeps at most. */
  peers: 29,
  /** Capture times this many seconds either side of a file's are looked through too. */
  windowSeconds: 2,
  /** Files of that window looked at at most. */
  windowRows: 200,
  /** Recordings of about a recording's length looked through at most, and of those compared. */
  lengthRows: 2_000,
  recordings: 200,
} as const;

/** What the rules read of one file. */
export type NearFacts = {
  id: string;
  mimetype?: string;
  /** The picture's size as shown: its raster turned by its angle. */
  width?: number;
  height?: number;
  takenAtUtc?: string;
  takenAtSource?: string;
  /** The capture time as the clock read it, without its offset (`takenAt`'s wall clock). */
  clock?: string;
  /** The file's name. */
  name?: string;
  /**
   * The camera's own clock reading in the file's metadata, to the second and without an offset, and
   * how it was written: its offset, and whether it is a container's date. None for a scan, whose
   * clock is the scanner's.
   */
  reading?: { at: string; written: string };
  /** The capture time's fraction of a second (EXIF `SubSecTimeOriginal`), when the file has one. */
  subSecond?: string;
  /** How many frames an animation has, or that it has several; absent for a still. */
  frames?: number | 'several';
  /** The program that wrote the file (EXIF `Software`). */
  software?: string;
  /** The model of the camera that took it. */
  model?: string;
  /** A recording's length, in seconds. */
  duration?: number;
};

/** The sources of a capture time that are a clock running at the moment of capture. */
const CLOCKS = new Set(['camera', 'gps']);

/** A vector as an embedding node holds it: its JSON text. Undefined for anything else. */
export const parseVector = (bytes: Uint8Array): number[] | undefined => {
  try {
    const value = JSON.parse(new TextDecoder().decode(bytes));
    return Array.isArray(value) && value.length > 0 && value.every((each) => typeof each === 'number') ? value : undefined;
  } catch {
    return undefined;
  }
};

/** The cosine of two vectors of one length; 0 when either is all zeros. */
export const cosine = (a: readonly number[], b: readonly number[]): number => {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na === 0 || nb === 0 ? 0 : dot / Math.sqrt(na * nb);
};

/** The display size of a raster `width`×`height` turned by `angle` degrees. */
export const displaySize = (width: unknown, height: unknown, angle: unknown): { width?: number; height?: number } => {
  if (typeof width !== 'number' || typeof height !== 'number') return {};
  const quarter = typeof angle === 'number' && Math.abs(angle) % 180 === 90;
  return quarter ? { width: height, height: width } : { width, height };
};

const seconds = (iso: string | undefined): number | undefined => {
  const ms = iso === undefined ? NaN : Date.parse(iso);
  return Number.isNaN(ms) ? undefined : ms / 1000;
};

/** A clock reading to the second, as seconds on a scale of its own; undefined for anything coarser. */
const readingSeconds = (clock: string | undefined): number | undefined =>
  clock !== undefined && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?$/.test(clock) ? seconds(`${clock}Z`) : undefined;

/**
 * How many seconds apart `a` and `b` were taken, both timed by a clock of one kind; undefined when
 * they were not timed so, or nothing says. Two readings of the camera's clock written alike answer
 * by themselves. Two written differently, or two capture times of one source, are as far apart as
 * the lesser of the gap between their readings and the gap between their instants.
 */
const clockGap = (a: NearFacts, b: NearFacts): number | undefined => {
  const apart = (one: number | undefined, other: number | undefined) => one === undefined || other === undefined ? [] : [Math.abs(one - other)];
  const instants = apart(seconds(a.takenAtUtc), seconds(b.takenAtUtc));
  const least = (gaps: number[]) => gaps.length > 0 ? Math.min(...gaps) : undefined;
  if (a.reading && b.reading) {
    const readings = apart(readingSeconds(a.reading.at), readingSeconds(b.reading.at));
    if (readings.length > 0) return a.reading.written === b.reading.written ? readings[0] : least([...readings, ...instants]);
  }
  if (!CLOCKS.has(a.takenAtSource ?? '') || a.takenAtSource !== b.takenAtSource) return undefined;
  return least([...instants, ...apart(readingSeconds(a.clock), readingSeconds(b.clock))]);
};

/** Whether a clock running at the moment of capture timed the file. */
const timed = (file: NearFacts): boolean => file.reading !== undefined || CLOCKS.has(file.takenAtSource ?? '');

/** Whether both files say the fraction of a second they were taken at, and it is one: `48` and `480` are. */
const sameFraction = (a: Pick<NearFacts, 'subSecond'>, b: Pick<NearFacts, 'subSecond'>): boolean | undefined =>
  a.subSecond === undefined || b.subSecond === undefined ? undefined : a.subSecond.startsWith(b.subSecond) || b.subSecond.startsWith(a.subSecond);

/** Whether both files say one fraction of a second, and it shows something: one of only zeros does not, as some cameras write it for every frame. */
const sharesFraction = (a: Pick<NearFacts, 'subSecond'>, b: Pick<NearFacts, 'subSecond'>): boolean => sameFraction(a, b) === true && !/^0*$/.test(a.subSecond!);

/**
 * Whether two files taken in one second are one capture whatever they are called: at one fraction of that second, and
 * not by two cameras.
 */
export const sameCapture = (a: Pick<NearFacts, 'subSecond' | 'model'>, b: Pick<NearFacts, 'subSecond' | 'model'>): boolean =>
  sharesFraction(a, b) && (a.model === undefined || b.model === undefined || a.model === b.model);

/**
 * Whether `a` and `b` were taken at two moments: timed by a clock of one kind, a second or more
 * apart, or in one second at two fractions of it. False when nothing says so.
 */
const twoMoments = (a: NearFacts, b: NearFacts): boolean => {
  const gap = clockGap(a, b);
  return gap !== undefined && (gap >= NEAR.momentSeconds || sameFraction(a, b) === false);
};

const STILL = /^image\//;

/** A name without its extension and without the number or word a second copy of it gets: `IMG_1(2).jpg`, `IMG_1 - copy.jpg`. */
const stemOf = (name: string): string => name.replace(/\.[^.]*$/, '').replace(/(\s?\(\d+\)|\s-?\s?(copy|kopia|kopi|kopie))$/i, '').toLowerCase();

/**
 * Whether `a` and `b` are shown to be one capture: taken in one second by one kind of clock, and,
 * for pictures, at one fraction of it or under one name, as a burst has several in a second.
 */
export const oneCapture = (a: NearFacts, b: NearFacts): boolean => {
  const gap = clockGap(a, b);
  if (gap === undefined || gap >= NEAR.momentSeconds || sameFraction(a, b) === false) return false;
  if (!STILL.test(a.mimetype ?? '')) return true;
  if (sharesFraction(a, b)) return true;
  return a.name !== undefined && b.name !== undefined && stemOf(a.name) === stemOf(b.name);
};

/** Whether one of two names is an edit's of the other: `IMG_0001-edited.jpg` (Google's), or `IMG_E0001.jpg` (Apple's). */
const isEditOf = (a: string, b: string): boolean => {
  const [one, other] = [stemOf(a), stemOf(b)];
  const original = (stem: string) => editedStem(stem) ?? (/^img_e\d/.test(stem) ? stem.replace('_e', '_') : undefined);
  return original(one) === other || original(other) === one;
};

const pixels = (file: NearFacts): number | undefined => file.width === undefined || file.height === undefined ? undefined : file.width * file.height;

/** Whether one of the two has fewer pixels than the other. */
const scaled = (a: NearFacts, b: NearFacts): boolean => {
  const [pa, pb] = [pixels(a), pixels(b)];
  return pa !== undefined && pb !== undefined && Math.min(pa, pb) < Math.max(pa, pb) * (1 - NEAR.pixelShare);
};

/** Whether the two have one shape; true when either's size is unknown. */
const sameShape = (a: NearFacts, b: NearFacts): boolean => {
  if (!pixels(a) || !pixels(b)) return true;
  const [ra, rb] = [a.width! / a.height!, b.width! / b.height!];
  return Math.abs(ra - rb) <= NEAR.shapeShare * Math.max(ra, rb);
};

/** Whether one of the two is an edit of the other, by its name or, at one size, by the program that wrote it. */
const edited = (a: NearFacts, b: NearFacts): boolean =>
  (a.name !== undefined && b.name !== undefined && isEditOf(a.name, b.name)) ||
  (a.software !== undefined && b.software !== undefined && a.software !== b.software && !scaled(a, b));

const isRaw = (file: NearFacts): boolean => isRawMimetype(file.mimetype) || isRawExtension(file.name ?? '');

/** Whether two pictures, their fingerprints `score` alike, are one picture. */
export const nearPictures = (a: NearFacts, b: NearFacts, score: number): boolean =>
  score >= NEAR.image && !isRaw(a) && !isRaw(b) && (a.frames ?? 1) === (b.frames ?? 1) && sameShape(a, b) && !edited(a, b) && !twoMoments(a, b) &&
  (scaled(a, b) || !timed(a) || !timed(b) || oneCapture(a, b));

/** Whether two recordings last as long, as `NEAR` allows. True when either length is unknown. */
export const sameLength = (a: number | undefined, b: number | undefined): boolean => {
  if (a === undefined || b === undefined) return true;
  return Math.abs(a - b) <= Math.max(NEAR.durationSeconds, NEAR.durationShare * Math.max(a, b));
};

/**
 * How many of `own`'s keyframes some keyframe of `other` matches, as a share, and the best match:
 * the vote two videos are compared by.
 */
export const keyframeVote = (own: readonly (readonly number[])[], other: readonly (readonly number[])[]): { share: number; best: number } => {
  if (own.length === 0 || other.length === 0) return { share: 0, best: 0 };
  let matched = 0;
  let best = 0;
  for (const frame of own) {
    const top = Math.max(...other.map((each) => cosine(frame, each)));
    best = Math.max(best, top);
    if (top >= NEAR.video) matched++;
  }
  return { share: matched / own.length, best };
};

/** Whether two videos, voted on as `keyframeVote` does, are one recording. */
export const nearVideos = (a: NearFacts, b: NearFacts, vote: { share: number }): boolean =>
  vote.share >= NEAR.keyframeShare && sameLength(a.duration, b.duration) && !twoMoments(a, b);

/** Whether two recordings, their aligned chromaprints `similarity` alike, are one recording. */
export const nearRecordings = (a: NearFacts, b: NearFacts, similarity: number): boolean => similarity >= NEAR.audio && sameLength(a.duration, b.duration) && !twoMoments(a, b);

/**
 * The lengths a recording `duration` seconds long may be alike to, as `sameLength` allows: from
 * the shortest whose own allowance reaches it to the longest within its own.
 */
export const lengthWindow = (duration: number): { from: number; to: number } => ({
  from: Math.min(duration - NEAR.durationSeconds, duration * (1 - NEAR.durationShare)),
  to: Math.max(duration + NEAR.durationSeconds, duration / (1 - NEAR.durationShare)),
});

/** A verified look-alike, as the check ranks them: the most alike first, then by id. */
type NearMatch = { id: string; score: number };

/** `matches` ranked, at most `NEAR.peers`; none for a hub (`NEAR.hub` matches or more). */
export const rankPeers = (matches: readonly NearMatch[]): { peers: NearMatch[]; hub: boolean } => {
  if (matches.length >= NEAR.hub) return { peers: [], hub: true };
  const ranked = [...matches].sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { peers: ranked.slice(0, NEAR.peers), hub: false };
};
