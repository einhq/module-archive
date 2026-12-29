/**
 * The rules a staging inbox's duplicate sets are resolved by, decided when a set is read: which
 * file is kept and why, which copies go, what the kept file would gain from them, and whether
 * `staging dedupe --apply` may resolve the set unasked. Pure: the reader hands in what it read
 * (`@archive/staging/duplicate-read`).
 *
 * An exact set is an original and its byte-identical staged copies. The original is kept: a
 * library file always, as nothing in staging drops or rewrites one, and otherwise the staged file
 * that arrived first — the one every copy's finding names — unless a person chose another of the
 * staged ones. Only copies in the folder read are dropped; the others are left for a read of
 * their own folder.
 *
 * A near set is staged files alike to each other, one through another, and the library files they
 * look like. One file is kept: a library file when there is one, and between staged files the better
 * picture (`decideNearSet`). Only files alike to that one are dropped, so two shots that one small
 * version resembles are never dropped for each other. `--apply` drops only what is plainly a lesser
 * version of a library picture, and leaves everything else to a person.
 */
import type { DuplicateBlock, DuplicateFlag, DuplicateKeepRule, DuplicateLesser, DuplicateNames, DuplicateReason, DuplicateWhere, MergeField } from '@archive/media/api';
import { saysAllOf } from '@archive/media/capture-resolve';
import { NEAR } from '@archive/media/near-duplicates';

/** What the rules know of one file of a set. */
export type RuleFile = {
  id: string;
  place: DuplicateWhere;
  /** A staged file in the folder read; a library file never is. */
  inScope: boolean;
  size?: number;
  description?: string;
  whenManual?: string;
  takenAt?: string;
  positionManual?: boolean;
  /** It has a `position` child: a place read from the file. */
  hasPosition: boolean;
  labels: string[];
  /** The reader has starred it. */
  starred: boolean;
  /** It has `comments/`, and `people/` tags. */
  hasComments: boolean;
  hasPeople: boolean;
  /** It has a paired sidecar, `<file>/sidecar`, files kept under it, `versions/`, and somebody said who took it. */
  hasSidecar: boolean;
  hasVersions: boolean;
  hasPhotographer: boolean;
  /** It is linked to a camera, and by a person. */
  hasCamera?: boolean;
  hasSaidCamera?: boolean;
  /** Somebody said which language the text in it is in. */
  hasSaidLanguage?: boolean;
};

/** An exact set as read: its original (undefined when the reader cannot find it with the copies' bytes), and its staged copies. */
export type ExactSetInput = {
  original: RuleFile | undefined;
  /** The original's id, as the copies name it. */
  originalId: string;
  copies: RuleFile[];
  /** Whether the reader may write the kept file, when the merge would fill it in. */
  keepWritable: (id: string) => boolean;
  /** A staged file of the set a person chose to keep. */
  chosen?: string;
};

/** What the rules decide about an exact set. */
type ExactSetRules = {
  keep: string;
  discard: string[];
  reasons: DuplicateReason[];
  /** Per dropped file, what it would fill into the kept one. */
  carries: Map<string, MergeField[]>;
  /** What the kept file would gain from all of them. */
  gains: MergeField[];
  reclaimableBytes: number;
  flags: DuplicateFlag[];
  bulk: boolean;
  blocked?: DuplicateBlock;
};

/** The order `MergeField`s are listed in. */
const FIELD_ORDER: MergeField[] = [
  'description',
  'time',
  'place',
  'camera',
  'labels',
  'photographer',
  'star',
  'language',
  'sidecar',
  'versions',
  'faces',
  'people',
  'comments',
  'albums',
];

/**
 * What merging `drop` into `keep` would fill in, as `merge-duplicates` does it, never overwriting:
 * a description, a hand-typed time or a place the kept file lacks, but for a time that its own says more exactly, labels it lacks, who took it, the
 * reader's star, a sidecar or files under it that it lacks, the drop's comments and `people/` tags. Not
 * foreseen here are people named in face boxes and a place linked by hand to a file that has a point:
 * telling a person's word from the machine's takes a read of each box and link.
 */
export const carriesOf = (keep: RuleFile, drop: RuleFile): MergeField[] => {
  const fields: MergeField[] = [];
  if (!keep.description && drop.description) fields.push('description');
  if (!keep.whenManual && drop.whenManual && !saysAllOf(keep.takenAt, drop.whenManual)) fields.push('time');
  if (!keep.positionManual && !keep.hasPosition && (drop.positionManual || drop.hasPosition)) fields.push('place');
  if (drop.hasSaidCamera && !keep.hasCamera) fields.push('camera');
  if (drop.labels.some((label) => !keep.labels.includes(label))) fields.push('labels');
  if (drop.hasPhotographer && !keep.hasPhotographer) fields.push('photographer');
  if (drop.starred && !keep.starred) fields.push('star');
  if (drop.hasSaidLanguage && !keep.hasSaidLanguage) fields.push('language');
  if (drop.hasSidecar && !keep.hasSidecar) fields.push('sidecar');
  if (drop.hasVersions && !keep.hasVersions) fields.push('versions');
  if (drop.hasPeople) fields.push('people');
  if (drop.hasComments) fields.push('comments');
  return fields;
};

/** The fields of `lists` together, in `MergeField` order. */
export const unionFields = (lists: Iterable<MergeField[]>): MergeField[] => {
  const all = new Set([...lists].flat());
  return FIELD_ORDER.filter((field) => all.has(field));
};

/** Why the kept file is kept: a person's choice, the library, or arriving first. */
const keepRule = (input: ExactSetInput, keep: string): DuplicateKeepRule =>
  input.chosen !== undefined && keep === input.chosen && keep !== input.originalId ? 'chosen' : input.original?.place === 'library' ? 'library' : 'earliest';

/**
 * Decide an exact set. Kept: the chosen staged file when there is one, else the original. Dropped:
 * every other staged file of the set in the folder read. Blocked when the original is not found
 * (`keep-gone`: gone, unreadable, or other bytes now), and when the merge would fill in a kept file
 * the reader cannot write (`keep-not-writable`; a star needs no write). `outside-scope` when a copy
 * lies outside the folder read.
 */
export const decideExactSet = (input: ExactSetInput): ExactSetRules => {
  const staged = [...(input.original?.place === 'inbox' ? [input.original] : []), ...input.copies];
  const chosen = input.chosen !== undefined ? staged.find((file) => file.id === input.chosen) : undefined;
  const keepFile = chosen ?? input.original;
  const keep = keepFile?.id ?? input.originalId;
  const dropped = staged.filter((file) => file.id !== keep && file.inScope);
  const carries = new Map(dropped.map((drop) => [drop.id, keepFile ? carriesOf(keepFile, drop) : []]));
  const gains = unionFields(carries.values());
  const rule = keepRule(input, keep);
  const blocked: DuplicateBlock | undefined = input.original === undefined
    ? 'keep-gone'
    : gains.some((field) => field !== 'star') && !input.keepWritable(keep)
    ? 'keep-not-writable'
    : undefined;
  return {
    keep,
    discard: dropped.map((file) => file.id),
    reasons: dropped.map((file) => ({ rule, keep, over: file.id })),
    carries,
    gains,
    reclaimableBytes: dropped.reduce((sum, file) => sum + (file.size ?? 0), 0),
    flags: staged.some((file) => file.id !== keep && !file.inScope) ? ['outside-scope'] : [],
    bulk: blocked === undefined && dropped.length > 0,
    ...(blocked ? { blocked } : {}),
  };
};

/** What the rules know of one file of a near set, beside what a merge would carry. */
export type NearRuleFile = RuleFile & {
  name: string;
  mimetype?: string;
  /** Its size as shown. */
  width?: number;
  height?: number;
  takenAtSource?: string;
};

/** Two files of a near set found alike: how alike, and whether they are shown to be one capture. */
export type NearLink = { a: string; b: string; score: number; capture: boolean };

/** A near set as read: its files, at least one of them staged, and which of them are alike. */
type NearSetInput = {
  files: NearRuleFile[];
  links: NearLink[];
  keepWritable: (id: string) => boolean;
  chosen?: string;
};

/** A format's rank when two staged look-alikes are compared: RAW above HEIC above TIFF and PNG above JPEG above WebP above GIF. */
const formatRank = (mimetype: string | undefined): number => {
  const type = (mimetype ?? '').toLowerCase();
  if (/dng|raw|x-(canon|nikon|sony|fuji|olympus|panasonic|pentax)/.test(type)) return 5;
  if (/hei[cf]/.test(type)) return 4;
  if (/tiff|png/.test(type)) return 3;
  if (/webp/.test(type)) return 1;
  if (/gif/.test(type)) return 0;
  return 2;
};

/** A capture time's source's rank: typed by a person, GPS, the camera, a sidecar, the file's name, none. */
const CAPTURE_RANK: Record<string, number> = { manual: 5, gps: 4, camera: 3, sidecar: 2, name: 1 };

/** A name a copy is given: `(2)`, a trailing `-1`, or `copy`. */
const COPY_NAME = /\(\d+\)|[-_ ]\d$|\bcopy\b|kopia/i;

const stemOf = (name: string): string => name.replace(/\.[^.]*$/, '');

/** What is put after a file's name, or before it, to name a copy of it: ` (2)`, ` - Copy`, ` copy 3`, `_1`; `Copy of `. */
const COPY_SUFFIX = /^(?:[\s_–-]*(?:copy|kopia))?(?:\s*\(\d+\)|[-_ ]\d)?$/i;
const COPY_PREFIX = /^(?:copy of|kopia av)\s+$/i;

/** Whether `name` is `other` with a copy's mark, whatever their letter case and extensions. */
export const isCopyNameOf = (name: string, other: string): boolean => {
  const [stem, base] = [stemOf(name).toLowerCase(), stemOf(other).toLowerCase()];
  if (stem.length <= base.length) return false;
  return (stem.startsWith(base) && COPY_SUFFIX.test(stem.slice(base.length))) || (stem.endsWith(base) && COPY_PREFIX.test(stem.slice(0, -base.length)));
};

/** How the names of one photo's files differ (`DuplicateNames`); letter case is no difference. */
export const namesDiffer = (names: readonly string[]): DuplicateNames => {
  const distinct = [...new Set(names.map((name) => name.toLowerCase()))];
  if (distinct.length < 2) return 'same';
  return distinct.some((base) => distinct.every((name) => name === base || isCopyNameOf(name, base))) ? 'marked' : 'other';
};

const pixelsOf = (file: NearRuleFile): number | undefined => file.width !== undefined && file.height !== undefined ? file.width * file.height : undefined;

/**
 * The first rule that tells two staged look-alikes apart, and which one it keeps: more pixels (by
 * more than a hundredth), a better format, a better capture time, more bytes, a name without a
 * copy's suffix, and else the one that arrived first (the smaller id).
 */
const preferred = (a: NearRuleFile, b: NearRuleFile): { keep: NearRuleFile; rule: DuplicateKeepRule; detail?: string } => {
  const pa = pixelsOf(a) ?? 0;
  const pb = pixelsOf(b) ?? 0;
  const size = (file: NearRuleFile) => `${file.width ?? '?'}×${file.height ?? '?'}`;
  if (pa > pb * 1.01) return { keep: a, rule: 'pixels', detail: `${size(a)} over ${size(b)}` };
  if (pb > pa * 1.01) return { keep: b, rule: 'pixels', detail: `${size(b)} over ${size(a)}` };
  const fa = formatRank(a.mimetype);
  const fb = formatRank(b.mimetype);
  if (fa !== fb) {
    return fa > fb ? { keep: a, rule: 'format', detail: `${a.mimetype} over ${b.mimetype}` } : { keep: b, rule: 'format', detail: `${b.mimetype} over ${a.mimetype}` };
  }
  const ca = CAPTURE_RANK[a.takenAtSource ?? ''] ?? 0;
  const cb = CAPTURE_RANK[b.takenAtSource ?? ''] ?? 0;
  if (ca !== cb) return ca > cb ? { keep: a, rule: 'capture' } : { keep: b, rule: 'capture' };
  if ((a.size ?? 0) !== (b.size ?? 0)) return (a.size ?? 0) > (b.size ?? 0) ? { keep: a, rule: 'bytes' } : { keep: b, rule: 'bytes' };
  const na = COPY_NAME.test(stemOf(a.name));
  const nb = COPY_NAME.test(stemOf(b.name));
  if (na !== nb) return na ? { keep: b, rule: 'name' } : { keep: a, rule: 'name' };
  return a.id < b.id ? { keep: a, rule: 'earliest' } : { keep: b, rule: 'earliest' };
};

/** What the rules decide about a near set: with the best likeness in it, how alike each file is to the one kept, and what makes those dropped lesser versions of it. */
type NearSetRules = ExactSetRules & { score?: number; scores: Map<string, number>; lesser?: DuplicateLesser };

/**
 * Whether `drop` knows when it was taken from more than its name, and `keep` neither does nor is told by
 * a merge, which carries only a time a person typed.
 */
const datedBetter = (keep: NearRuleFile, drop: NearRuleFile): boolean =>
  drop.takenAtSource !== 'manual' &&
  (CAPTURE_RANK[drop.takenAtSource ?? ''] ?? 0) > CAPTURE_RANK.name && (CAPTURE_RANK[keep.takenAtSource ?? ''] ?? 0) <= CAPTURE_RANK.name;

/**
 * What makes `drop` a lesser version of `keep`, alike by `link`: fewer pixels, or the same capture
 * at the same size, in no better a format and no more bytes, as when a photo service compressed it
 * again. Undefined for one that is not, or whose date is better.
 */
const lesserBy = (keep: NearRuleFile, drop: NearRuleFile, link: NearLink): DuplicateLesser | undefined => {
  const [kept, dropped] = [pixelsOf(keep), pixelsOf(drop)];
  if (kept === undefined || dropped === undefined || dropped > kept || datedBetter(keep, drop)) return undefined;
  if (dropped < kept) return 'smaller';
  const compressed = link.capture && formatRank(drop.mimetype) <= formatRank(keep.mimetype) && drop.size !== undefined && keep.size !== undefined && drop.size <= keep.size;
  return compressed ? 'recompressed' : undefined;
};

/**
 * Decide a near set. Kept: the chosen file; else the library file most alike to a staged one when
 * there is a library file, and among staged files the best by `preferred`. Nothing in staging drops
 * a library file, so a staged one chosen beside it keeps both. Dropped: the staged files in the folder read
 * that are alike to the kept one; a file alike only to another of the set stays. Flagged
 * `several-originals` when a file dropped is alike to another file at least as large that stays,
 * and is not shown to be the kept one's capture. A set is `lesser` when every file it drops is a
 * lesser version of the one kept (`lesserBy`), at least `NEAR.bulkScore` alike to it, and it has no
 * flag but `outside-scope`. `--apply` resolves only such a set against the library; every other
 * set is for a person to look at (`needs-review`).
 */
export const decideNearSet = (input: NearSetInput): NearSetRules => {
  const fileOf = new Map(input.files.map((file) => [file.id, file]));
  /** Each file's links, by the other file. */
  const alike = new Map(input.files.map((file) => [file.id, new Map<string, NearLink>()]));
  for (const link of input.links) {
    alike.get(link.a)?.set(link.b, link);
    alike.get(link.b)?.set(link.a, link);
  }
  const staged = input.files.filter((file) => file.place === 'inbox');
  const closest = (file: NearRuleFile) => Math.max(0, ...[...alike.get(file.id)!.values()].map((link) => link.score));
  const library = input.files.filter((file) => file.place === 'library').sort((a, b) => closest(b) - closest(a) || (a.id < b.id ? -1 : 1));
  const chosen = input.chosen !== undefined ? fileOf.get(input.chosen) : undefined;
  let keepFile: NearRuleFile;
  let rule: DuplicateKeepRule | undefined;
  if (chosen) {
    keepFile = chosen;
    rule = 'chosen';
  } else if (library.length > 0) {
    keepFile = library[0];
    rule = 'library';
  } else keepFile = staged.reduce((best, file) => preferred(best, file).keep);
  const keep = keepFile.id;
  const toKeep = alike.get(keep)!;
  const candidates = staged.filter((file) => toKeep.has(file.id));
  const dropped = candidates.filter((file) => file.inScope);
  const gone = new Set(dropped.map((file) => file.id));
  const reasons: DuplicateReason[] = dropped.map((file) => {
    if (rule) return { rule, keep, over: file.id };
    const why = preferred(keepFile, file);
    return { rule: why.rule, keep, over: file.id, ...(why.detail ? { detail: why.detail } : {}) };
  });
  const carries = new Map(dropped.map((drop) => [drop.id, carriesOf(keepFile, drop)]));
  const gains = unionFields(carries.values());
  const flags: DuplicateFlag[] = [];
  if (candidates.some((file) => !file.inScope)) flags.push('outside-scope');
  if (keepFile.place === 'library' && candidates.some((file) => (pixelsOf(file) ?? 0) > (pixelsOf(keepFile) ?? Infinity))) flags.push('staged-larger');
  const elsewhere = (file: NearRuleFile) =>
    [...alike.get(file.id)!.keys()].some((id) => id !== keep && !gone.has(id) && (pixelsOf(fileOf.get(id)!) ?? 0) >= (pixelsOf(file) ?? 0));
  if (dropped.some((file) => !toKeep.get(file.id)!.capture && elsewhere(file))) flags.push('several-originals');
  const unwritable = gains.some((field) => field !== 'star') && !input.keepWritable(keep);
  const versions = dropped.map((file) => toKeep.get(file.id)!.score >= NEAR.bulkScore ? lesserBy(keepFile, file, toKeep.get(file.id)!) : undefined);
  const lesser = versions.length === 0 || versions.includes(undefined) || flags.some((flag) => flag !== 'outside-scope')
    ? undefined
    : versions.includes('smaller')
    ? 'smaller'
    : 'recompressed';
  const bulk = !unwritable && lesser !== undefined && rule === 'library';
  const blocked: DuplicateBlock | undefined = unwritable ? 'keep-not-writable' : !bulk ? 'needs-review' : undefined;
  return {
    keep,
    discard: dropped.map((file) => file.id),
    reasons,
    carries,
    gains,
    reclaimableBytes: dropped.reduce((sum, file) => sum + (file.size ?? 0), 0),
    flags,
    ...(lesser ? { lesser } : {}),
    bulk,
    scores: new Map([...toKeep].map(([id, link]) => [id, link.score])),
    ...(blocked ? { blocked } : {}),
    ...(input.links.length > 0 ? { score: Math.max(...input.links.map((link) => link.score)) } : {}),
  };
};
