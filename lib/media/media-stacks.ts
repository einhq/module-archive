/** Versioned album-local photo-stack metadata stored in `attrs.mediaStacks`. */

export const MEDIA_STACKS_ATTR = 'mediaStacks';
export const MEDIA_STACKS_VERSION = 1 as const;

/** The folder in a stack's front that holds a folder of links for each album stacking it, named by the album's id. */
export const STACK_DIR = 'stack';

/** What marks an album's folder of links in `STACK_DIR` as made by `album-stack`. */
export type StackMarker = { mediaStack?: { version?: number; albumId?: string } };

/** Whether `attrs` mark a folder as the links of the stack in the album `albumId`. */
export const isStackOf = (attrs: StackMarker, albumId: string): boolean => attrs.mediaStack?.version === MEDIA_STACKS_VERSION && attrs.mediaStack.albumId === albumId;

export type MediaStackGroup = {
  /** Stable file-node id selected as the album tile and lightbox entry. */
  frontId: string;
  /** Every file id in chronological order, including `frontId`. */
  memberIds: string[];
  /**
   * Chosen by hand rather than found by similarity. A refresh keeps it as it is
   * (minus members that left the album) instead of re-deriving it.
   */
  manual?: true;
};

export type AlbumMediaStacks = {
  version: typeof MEDIA_STACKS_VERSION;
  threshold: number;
  maxGapSeconds: number;
  sourceSignature: string;
  computedAt: string;
  /** File ids that must remain separate in this album. */
  excludedIds: string[];
  groups: MediaStackGroup[];
};

const strings = (value: unknown): string[] | undefined => Array.isArray(value) && value.every((entry) => typeof entry === 'string') ? [...value] : undefined;

/** Parse untrusted node attrs without letting a malformed manifest affect album reads. */
export function parseAlbumMediaStacks(value: unknown): AlbumMediaStacks | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const raw = value as Record<string, unknown>;
  if (raw.version !== MEDIA_STACKS_VERSION) return undefined;
  if (typeof raw.threshold !== 'number' || !Number.isFinite(raw.threshold) || raw.threshold < 0 || raw.threshold > 1) return undefined;
  if (typeof raw.maxGapSeconds !== 'number' || !Number.isFinite(raw.maxGapSeconds) || raw.maxGapSeconds < 0) return undefined;
  if (typeof raw.sourceSignature !== 'string' || typeof raw.computedAt !== 'string') return undefined;
  const excludedIds = strings(raw.excludedIds);
  if (!excludedIds || !Array.isArray(raw.groups)) return undefined;
  const excluded = new Set(excludedIds);
  if (excluded.size !== excludedIds.length) return undefined;

  const groups: MediaStackGroup[] = [];
  const seen = new Set<string>();
  for (const entry of raw.groups) {
    if (!entry || typeof entry !== 'object') return undefined;
    const group = entry as Record<string, unknown>;
    const memberIds = strings(group.memberIds);
    if (
      typeof group.frontId !== 'string' || !memberIds || memberIds.length < 2 || !memberIds.includes(group.frontId) ||
      new Set(memberIds).size !== memberIds.length || memberIds.some((id) => seen.has(id) || excluded.has(id))
    ) {
      return undefined;
    }
    for (const id of memberIds) seen.add(id);
    groups.push({ frontId: group.frontId, memberIds, ...(group.manual === true ? { manual: true as const } : {}) });
  }

  return {
    version: MEDIA_STACKS_VERSION,
    threshold: raw.threshold,
    maxGapSeconds: raw.maxGapSeconds,
    sourceSignature: raw.sourceSignature,
    computedAt: raw.computedAt,
    excludedIds,
    groups,
  };
}

type MediaStackIndex = {
  frontByMemberId: ReadonlyMap<string, string>;
  countByFrontId: ReadonlyMap<string, number>;
};

/** Fast lookup used by album search to collapse members onto their selected front. */
export function indexAlbumMediaStacks(stacks: AlbumMediaStacks | undefined): MediaStackIndex {
  const frontByMemberId = new Map<string, string>();
  const countByFrontId = new Map<string, number>();
  for (const group of stacks?.groups ?? []) {
    countByFrontId.set(group.frontId, group.memberIds.length);
    for (const id of group.memberIds) frontByMemberId.set(id, group.frontId);
  }
  return { frontByMemberId, countByFrontId };
}

/** An album photos leave: its manifest, and the ids of every photo it held before they left. */
export type MediaStackSource = { stacks: AlbumMediaStacks; held: ReadonlySet<string> };

/** Whether a person made `group` or chose its front: found by similarity, it shows its first photo. */
const isCurated = (group: MediaStackGroup): boolean => group.manual === true || group.frontId !== group.memberIds[0];

/** `group` with only the photos `keep` says, the first of them the front when its own went; undefined below two. */
const trimGroup = (group: MediaStackGroup, keep: (id: string) => boolean): MediaStackGroup | undefined => {
  const memberIds = group.memberIds.filter(keep);
  if (memberIds.length < 2) return undefined;
  return { ...group, frontId: memberIds.includes(group.frontId) ? group.frontId : memberIds[0], memberIds };
};

/** The album `attrs` belong to as one photos leave, `ids` being all it held; undefined when a person chose nothing in its stacks. */
export function mediaStackSource(attrs: Record<string, unknown>, ids: Iterable<string>): MediaStackSource | undefined {
  const stacks = parseAlbumMediaStacks(attrs[MEDIA_STACKS_ATTR]);
  if (!stacks || (stacks.excludedIds.length === 0 && !stacks.groups.some(isCurated))) return undefined;
  return { stacks, held: new Set(ids) };
}

/**
 * The manifest `into` of the album that takes the photos `arriving`, with what a person chose
 * about them in the albums they leave: a stack made by hand, or whose front was chosen, when all
 * of it that its album still held arrives, and each photo kept apart. What `into` says about an
 * arriving photo gives way. Undefined when nothing comes along, and `into` stays as it is.
 *
 * The answer has no source signature, so the next `album-stack refresh` works the album out anew,
 * keeping these choices, and makes the stacks' links.
 */
export function carryMediaStacks(
  into: AlbumMediaStacks | undefined,
  sources: readonly MediaStackSource[],
  arriving: ReadonlySet<string>,
): AlbumMediaStacks | undefined {
  const excludedIds = new Set(sources.flatMap(({ stacks }) => stacks.excludedIds.filter((id) => arriving.has(id))));
  const carried = sources.flatMap(({ stacks, held }) =>
    stacks.groups.filter(isCurated).flatMap((group) => trimGroup(group, (id) => held.has(id)) ?? []).filter((group) => group.memberIds.every((id) => arriving.has(id)))
  );
  if (carried.length === 0 && excludedIds.size === 0) return undefined;
  const base = into ?? sources[0].stacks;
  return {
    version: MEDIA_STACKS_VERSION,
    threshold: base.threshold,
    maxGapSeconds: base.maxGapSeconds,
    sourceSignature: '',
    computedAt: new Date().toISOString(),
    excludedIds: [...into?.excludedIds.filter((id) => !arriving.has(id)) ?? [], ...excludedIds].sort(),
    groups: [...into?.groups.flatMap((group) => trimGroup(group, (id) => !arriving.has(id)) ?? []) ?? [], ...carried],
  };
}

/**
 * `stacks` with the photo `to` where it says something about `from`, which it takes the place of in
 * the album; undefined when it says nothing about that. The answer has no source signature, so the
 * next `album-stack refresh` works out anew what no person chose in it.
 */
export function replaceInMediaStacks(stacks: AlbumMediaStacks, from: string, to: string): AlbumMediaStacks | undefined {
  if (!stacks.excludedIds.includes(from) && !stacks.groups.some((group) => group.memberIds.includes(from))) return undefined;
  const put = (id: string): string => id === from ? to : id;
  return {
    ...stacks,
    sourceSignature: '',
    computedAt: new Date().toISOString(),
    excludedIds: stacks.excludedIds.filter((id) => id !== to).map(put).sort(),
    groups: stacks.groups.flatMap((group) => {
      const rest = trimGroup(group, (id) => id !== to);
      return rest ? [{ ...rest, frontId: put(rest.frontId), memberIds: rest.memberIds.map(put) }] : [];
    }),
  };
}
