/**
 * Person node lifecycle for the people area — slugs, unnamed (auto-created)
 * people, naming and merging.
 *
 * Face recognition mints a person for every identity it finds, long before
 * anyone has said who that is. Those live under `/archive/people/unknown/<ulid>` marked
 * `attrs.unnamed`, and are ordinary `person` nodes in every other respect. The
 * separate directory is what keeps them out of the way for free: everything
 * that lists people (`ls -l /people`, `search-people`) reads the *direct*
 * children of `/people`, so an unnamed person is invisible to it without a
 * single filter.
 *
 * Naming one moves it to `/people/<slug>`, and renaming moves a named one. A move
 * re-parents the existing node rather than creating a new one, so the node id
 * survives — which matters because every recognized face refers to its person by
 * id, and a copy-and-delete would strand all of them. What refers to a person by
 * path follows the move (`@archive/rename`).
 *
 * Imported by the #!ts bins via the @archive/people/person alias (a bin copied to /tmp
 * cannot use relative imports, but the alias resolves to this file, whose own
 * relative imports resolve normally).
 */

import { fileOfSpeaker, longestTurn, type Span } from '@archive/media/speakers';
import { PEOPLE_ROOT } from '@archive/paths';
import { moveSources, readSources, SOURCES_DIR } from '@archive/sources';
import { PERSON_FILES_DIR } from '@archive/people/files';
import type { AttrCondition, Command, NodeAggregateQuery } from '@ein/client';
import { ADMIN_ACCESS, matchLinkAccess, repointFormerUsers, unlistedRoots, verifyAccess } from '@ein/client';
import { COVER_LINK_NAME, HOMES_PATH, USER_TRASH_DIR } from '@ein/paths';
import { basename, dirname, resolve } from '@std/path';
import { ulid } from '@std/ulid';
import { CHILDREN_DIR, createRelationPair, makeCtx, PARENTS_DIR, PARTNERS_DIR, readRelationDir, removeRelationPair, wouldCreateCycle } from '@archive/people/genealogy';
import type { PersonAttrs, PersonGender } from '@archive/people/types';
import type { FaceDoubtView } from '@archive/people/api';
import { LINK_LIMIT, moveNamed, reachingAll, slugOf, uniqueSlug } from '@archive/rename';
import { HOMES_DIR } from '@archive/people/residence';
import { COMMENTS_DIR, EVENTS_DIR, MEASUREMENTS_DIR, moveHoldings, planHoldings } from './holdings.ts';
import { CROP_PADDING, MAX_CROP_DIMENSION } from '@archive/media/face-crop';
import { FACE_EMBEDDING_NAME, REGION_TYPE } from '@archive/media/regions';
import { withAssignLock } from '@archive/people/assign-lock';
import { facesBeforeBirth } from '@archive/people/before-birth';
import { readStoryboards } from '@media/storyboard';
import type { Storyboard } from '@media/api';

// Re-exported so #!ts bins can reach the person types: a bin is copied to /tmp
// and cannot use relative imports, only the import map's aliases.
export type { PersonAttrs, PersonGender };

// Derive the concrete vfs/access types from the Command surface so the module
// does not import core internals directly.
export type Vfs = Command['sys']['vfs'];
export type Access = Command['access'];

export { PEOPLE_ROOT };
const UNKNOWN_DIR = 'unknown';
export const UNKNOWN_ROOT = `${PEOPLE_ROOT}/${UNKNOWN_DIR}`;

export const NODE_TYPE_PERSON = 'person';
const NODE_TYPE_DIRECTORY = 'directory';

/** Attrs an auto-created person carries on top of the ordinary person shape. */
type UnnamedAttrs = {
  /** Present and true only while nobody has named this person. */
  unnamed?: boolean;
  /** What produced the person: `face` for face recognition, `voice` for a voiceprint. */
  origin?: string;
  /** The command that created it (`assign-faces` | `cluster-faces`). */
  createdBy?: string;
  /** Node id of the face that seeded the person — the thumbnail to show. */
  representativeFaceId?: string;
  createdAt?: string;
};

export type PersonNodeAttrs = PersonAttrs & UnnamedAttrs;

/** The placeholder name of an unnamed person, from the slug they are created with. */
const placeholderName = (slug: string): string => `Unknown ${slug.slice(-6).toUpperCase()}`;

/** The attrs an unnamed person is created with. */
const UNNAMED_ATTRS: ReadonlySet<string> = new Set(['name', 'unnamed', 'origin', 'createdBy', 'representativeFaceId', 'createdAt'] satisfies (keyof PersonNodeAttrs)[]);

/**
 * Whether somebody wrote something on the unnamed person at `path`: an attr they were not created
 * with, or a name that is not their placeholder, which `person-update` gives without moving them.
 */
export const isWrittenOn = (path: string, attrs: PersonNodeAttrs): boolean =>
  attrs.name !== placeholderName(basename(path)) || Object.keys(attrs).some((key) => !UNNAMED_ATTRS.has(key));

/** Whether the person is still there, hidden ones too: ids of people outlive those merged or taken away. */
export const isPersonLeft = async (vfs: Vfs, personId: string): Promise<boolean> =>
  (await vfs.getNodesByIds(ADMIN_ACCESS, [personId])).get(personId)?.type === NODE_TYPE_PERSON;

/** True while nobody has named this person. */
export const isUnnamed = (attrs: PersonNodeAttrs | undefined): boolean => attrs?.unnamed === true;

const ensureDir = async (vfs: Vfs, access: Access, path: string): Promise<void> => {
  await vfs.ensure(access, NODE_TYPE_DIRECTORY, dirname(path), basename(path));
};

/** `/archive/people` then `/archive/people/unknown` — `ensure` needs the parent to exist. */
const ensureUnknownRoot = async (vfs: Vfs, access: Access): Promise<void> => {
  await ensureDir(vfs, access, PEOPLE_ROOT);
  await ensureDir(vfs, access, UNKNOWN_ROOT);
};

type CreateUnnamedOptions = {
  representativeFaceId?: string;
  /** Command name recorded in `attrs.createdBy`. */
  createdBy: string;
  /**
   * What found this person, recorded in `attrs.origin`. Defaults to `face`.
   *
   * `voice` people arrive with no `representativeFaceId`: there is no crop to show, because
   * what identified them was a span of audio. Anything that grows a thumbnail for an unnamed
   * person has to branch on this rather than assume a face is there.
   */
  origin?: string;
};

export type UnnamedPerson = { id: string; path: string; name: string };

/**
 * Create an unnamed person under `/archive/people/unknown`.
 *
 * The display name is never empty, since an empty string would render as a
 * blank row. A short ULID-derived suffix makes it unique and stable without
 * pretending to be a real name.
 */
export const createUnnamedPerson = async (
  vfs: Vfs,
  access: Access,
  opts: CreateUnnamedOptions,
): Promise<UnnamedPerson> => {
  await ensureUnknownRoot(vfs, access);

  const slug = ulid().toLowerCase();
  const name = placeholderName(slug);
  const path = `${UNKNOWN_ROOT}/${slug}`;

  const attrs: PersonNodeAttrs = {
    name,
    unnamed: true,
    origin: opts.origin ?? 'face',
    createdBy: opts.createdBy,
    createdAt: new Date().toISOString().replace(/\.\d+Z$/, 'Z'),
  };
  if (opts.representativeFaceId) attrs.representativeFaceId = opts.representativeFaceId;

  const node = await vfs.create(access, NODE_TYPE_PERSON, UNKNOWN_ROOT, slug, {
    attrs,
  });

  // Same shape as a person-create person, so nothing downstream has to special-case one.
  await vfs.ensure(access, NODE_TYPE_DIRECTORY, path, EVENTS_DIR);

  return { id: node.id, path, name };
};

const FACE_QUERY_LIMIT = 500000;

/**
 * The regions assigned to a person — faces and hand-drawn or imported tags alike, since both
 * say the person is in that photo. `faceEmbeddingsOf` tells the two apart.
 */
export const regionsOf = (vfs: Vfs, access: Access, personId: string) =>
  vfs.query(access, {
    types: [REGION_TYPE],
    where: [{ ref: 'personId', op: 'eq', value: personId }],
    limit: FACE_QUERY_LIMIT,
  });

/** A voice turn assigned to someone. */
const VOICE_HOLDINGS: AttrCondition[] = [{ ref: 'embeddingType', op: 'eq', value: 'voice' }, { ref: 'personId', op: 'exists' }];

/**
 * The users' trashes, `<home>/.trash`, of the homes that have one: the homes in one read and their
 * entries in another, as each one named costs the aggregate a walk. Read with administrative
 * access, as the unlisted trees are: leaving rows out of a count reveals nothing.
 */
export const trashRoots = async (vfs: Vfs): Promise<string[]> => {
  const homes = await vfs.children(ADMIN_ACCESS, HOMES_PATH).catch(() => []);
  const links = await vfs.getChildLinksByIds(ADMIN_ACCESS, homes.map((home) => home.node.id));
  return homes.filter((home) => links.get(home.node.id)?.some((link) => link.name === USER_TRASH_DIR)).map((home) => `${HOMES_PATH}/${home.name}/${USER_TRASH_DIR}`);
};

/**
 * The scope that leaves out of an aggregate the faces, boxes and voices of files in a trash, and
 * of files in `also`: a list of them (`regionsOf`, `person-faces`) does not show what lies in a
 * trash, so a count must not either. A face or voice lies under its file, below where `notWithin`
 * reaches, so it is judged by the file it names; one that names no file is kept.
 */
export const heldScope = async (vfs: Vfs, also: readonly string[] = []): Promise<Pick<NodeAggregateQuery, 'notWithin' | 'notWithinBy'>> => {
  const roots = [...also, ...await trashRoots(vfs)];
  return roots.length > 0 ? { notWithin: roots, notWithinBy: 'fileId' } : {};
};

/**
 * How many regions and voices each person holds, `personId → count`, in two aggregates. A
 * person missing from the map holds nothing: an orphan, if nobody named them. What lies in a
 * trash is held too, as it comes back with a restore; only emptying the trash lets go of it.
 */
export const holdingsByPerson = async (cmd: Pick<Command, 'sys' | 'access'>): Promise<Map<string, number>> => {
  const counts = new Map<string, number>();
  const add = (buckets: { key: string[]; count: number }[]) => {
    for (const bucket of buckets) if (bucket.key[0]) counts.set(bucket.key[0], (counts.get(bucket.key[0]) ?? 0) + bucket.count);
  };
  add(await cmd.sys.vfs.aggregate(cmd.access, { types: [REGION_TYPE], where: [{ ref: 'personId', op: 'exists' }], group: [{ ref: 'personId' }] }));
  add(await cmd.sys.vfs.aggregate(cmd.access, { types: ['embedding'], where: VOICE_HOLDINGS, group: [{ ref: 'personId' }] }));
  return counts;
};

/**
 * How many files of the library each person is seen or heard in, `personId → count`: a picture
 * with a face or box of theirs, a recording with their voice, each once however many of them it
 * holds. Files in an unlisted tree (staging) are left out, as search leaves them out, and so are
 * files in a trash (`heldScope`); so is a box that names no file.
 */
export const picturesByPerson = async (cmd: Pick<Command, 'sys' | 'access'>): Promise<Map<string, number>> => {
  const listed = await heldScope(cmd.sys.vfs, await unlistedRoots(cmd.sys.vfs));
  const byFile = [
    ...await cmd.sys.vfs.aggregate(cmd.access, {
      types: [REGION_TYPE],
      where: [{ ref: 'personId', op: 'exists' }, { ref: 'fileId', op: 'exists' }],
      group: [{ ref: 'personId' }, { ref: 'fileId' }],
      ...listed,
    }),
    ...await cmd.sys.vfs.aggregate(cmd.access, {
      types: ['embedding'],
      where: [...VOICE_HOLDINGS, { ref: 'fileId', op: 'exists' }],
      group: [{ ref: 'personId' }, { ref: 'fileId' }],
      ...listed,
    }),
  ];
  const files = new Map<string, Set<string>>();
  for (const { key: [personId, fileId] } of byFile) {
    if (!personId || !fileId) continue;
    files.set(personId, (files.get(personId) ?? new Set()).add(fileId));
  }
  return new Map([...files].map(([personId, held]) => [personId, held.size]));
};

/**
 * The face embedding under each region that has one, `region id → embedding id`, in one batched
 * lookup. A region absent from the map is a tag: a box, no vector, no vote in recognition.
 */
export const faceEmbeddingsOf = async (vfs: Vfs, access: Access, regionIds: string[]): Promise<Map<string, string>> => {
  const out = new Map<string, string>();
  if (regionIds.length === 0) return out;
  for (const [id, children] of await vfs.getChildLinksByIds(access, regionIds)) {
    const child = children.find((link) => link.name === FACE_EMBEDDING_NAME);
    if (child) out.set(id, child.id);
  }
  return out;
};

/**
 * The voices of recordings currently assigned to a person: speaker nodes, by node id.
 *
 * A sibling of `regionsOf` rather than a parameter on it. The two answer different questions —
 * "which photos show this person" and "which recordings is this person heard in" — and every
 * caller knows which one it wants.
 */
export const voicesOf = (vfs: Vfs, access: Access, personId: string) =>
  vfs.query(access, {
    types: ['embedding'],
    where: [{ ref: 'embeddingType', op: 'eq', value: 'voice' }, { ref: 'personId', op: 'eq', value: personId }],
    limit: FACE_QUERY_LIMIT,
  });

/**
 * Hand the voices whose lip-sync match (`asdPersonId`) names a person on to `toId`, the person they
 * were merged into, or clear it when they are deleted (`null`), in a trash too. The match is
 * evidence `assign-speakers` votes with, so it follows the person as their voices do.
 */
export const moveSeenSpeaking = async (vfs: Vfs, access: Access, personId: string, toId: string | null): Promise<void> => {
  const voices = await vfs.query(access, {
    types: ['embedding'],
    where: [{ ref: 'embeddingType', op: 'eq', value: 'voice' }, { ref: 'asdPersonId', op: 'eq', value: personId }],
    trashed: true,
    limit: FACE_QUERY_LIMIT,
  });
  for (const voice of voices) await vfs.update(access, voice.absPath, { follow: false, attrs: { asdPersonId: toId } });
};

/**
 * The attrs that say a region or voice is not a person at all: no identity, and locked, so the
 * next `assign-faces` or `cluster-faces` run leaves it alone rather than re-tagging it. `null`
 * removes a key.
 */
export const NOT_A_PERSON = { personId: null, personSource: null, personConfidence: null, personAssignedAt: null, assignLocked: true } as const;

/** Whether any region or voice names the person, one in a trash or out of everyone's reach too: it would be left naming nobody if they were removed. */
const isHoldingAnything = async (vfs: Vfs, access: Access, personId: string): Promise<boolean> => {
  const names = (types: string[], where: AttrCondition[]) =>
    vfs.query(reachingAll(access), { types, where: [...where, { ref: 'personId', op: 'eq', value: personId }], trashed: true, limit: 1 });
  return (await names([REGION_TYPE], [])).length > 0 || (await names(['embedding'], [{ ref: 'embeddingType', op: 'eq', value: 'voice' }])).length > 0;
};

/** What became of a person once regions or voices left them. */
type Released = { personPath: string | null; personRemoved: boolean; representativeChanged: boolean };

/**
 * Tidy up a person after some of their regions or voices have left them, removed or moved to
 * someone else; `goneIds` are those nodes' ids.
 *
 * An unnamed person left holding nothing, also of what the caller cannot reach, is deleted, since
 * nothing leads back to them any more.
 * Anyone else keeps going, and a representative face among the gone is replaced by a region they
 * still hold.
 */
export const releasePerson = async (vfs: Vfs, access: Access, personId: string, goneIds: ReadonlySet<string>): Promise<Released> => {
  const entries = await vfs.resolveId(access, personId).catch(() => []);
  const personPath = entries.map((entry) => entry.vfsAbsPath).find((path) => dirname(path) === UNKNOWN_ROOT) ?? entries[0]?.vfsAbsPath ?? null;
  const person = personPath ? await vfs.get<PersonNodeAttrs>(access, personPath, { follow: false }).catch(() => undefined) : undefined;
  const released: Released = { personPath, personRemoved: false, representativeChanged: false };
  if (!personPath || !person) return released;

  const remainingFaces = await regionsOf(vfs, access, personId);
  const removable = dirname(personPath) === UNKNOWN_ROOT && isUnnamed(person.attrs);
  if (removable && remainingFaces.length === 0 && !await isHoldingAnything(vfs, access, personId)) {
    await vfs.unlink(access, personPath, UNKNOWN_ROOT, { recursive: true });
    // The person is gone by now, and a match that names nobody is not counted: failing to clear it is no failure of the removal.
    await moveSeenSpeaking(vfs, reachingAll(access), personId, null).catch(() => {});
    return { ...released, personRemoved: true };
  }
  const representative = person.attrs.representativeFaceId;
  if (representative && goneIds.has(representative)) {
    await vfs.update(access, personPath, { attrs: { representativeFaceId: remainingFaces[0]?.node.id ?? null } });
    return { ...released, representativeChanged: true };
  }
  return released;
};

/** A region lives at `<image>/regions/<name>`, so the image is already in hand. */
const REGION_PATH = /^(.*)\/regions\/[^/]+$/;

/** One region as the UI needs it: where the crop is, and which photo it came from. */
export type FaceView = {
  /** The region. The crop is the child `image.avif`, and may be absent — see `faceView`. */
  facePath: string;
  /** A version of the crop's bytes, for its URL (`?v=`): a crop cut again keeps its path. Absent on crops cut before it was kept. */
  cropVersion?: string;
  /** A face the detector found, with a vector; false for a box a human drew or an import carried. */
  hasFace: boolean;
  /** The photo this face was cut from; absent when the face sits somewhere unexpected. */
  filePath?: string;
  fileId?: string;
  /** The source photo's wall clock — what a caption shows. */
  takenAt?: string;
  /** The source photo's instant — what `--sort date` orders on. */
  takenAtUtc?: string;
  /** The source photo's type and stored size, read with its capture time, so a viewer can open it. */
  mimetype?: string;
  width?: number;
  height?: number;
  angle?: number;
  /**
   * The crop's own size in pixels, so a grid can lay it out before it loads. Computed from the
   * box and the photo's size rather than read off every crop node — see `faceCropSize`.
   */
  cropWidth?: number;
  cropHeight?: number;
  /** Head pose in degrees (`@archive/media/face-pose`); absent for faces detected before EMS reported it. */
  pose?: { pitch: number; yaw: number; roll: number };
  confidence: number;
  personSource?: string;
  /** Why the face's person is in question; `person-faces` fills it for a page. */
  doubt?: FaceDoubtView;
  /** The day, or as much of it as is known, the photo was taken; `person-faces` fills it when it sorts by time. */
  date?: string;
};

type FracBox = { x: number; y: number; width: number; height: number };

/**
 * The pixel size of a face crop, from its box and the photo's stored size: the padded box in
 * the display frame, clamped to the frame, then fitted inside the crop bound without enlarging —
 * what `faceCropRect` and `faceCropTarget` ask EMS for. It answers for every crop without
 * reading one node per face. Undefined when the photo's size or the box is unknown.
 */
export const faceCropSize = (
  box: FracBox | undefined,
  image: { width?: unknown; height?: unknown; angle?: unknown } | undefined,
): { width: number; height: number } | undefined => {
  const rawWidth = image?.width, rawHeight = image?.height;
  if (!box || typeof rawWidth !== 'number' || typeof rawHeight !== 'number' || !(rawWidth > 0 && rawHeight > 0)) return undefined;
  const angle = Number(image?.angle ?? 0);
  const [frameWidth, frameHeight] = angle === 90 || angle === 270 ? [rawHeight, rawWidth] : [rawWidth, rawHeight];
  const x = Math.min(Math.max(box.x, 0), 1), y = Math.min(Math.max(box.y, 0), 1);
  const w = Math.round(Math.min(Math.max(box.width, 0), 1 - x) * frameWidth);
  const h = Math.round(Math.min(Math.max(box.height, 0), 1 - y) * frameHeight);
  const px = Math.round(x * frameWidth), py = Math.round(y * frameHeight);
  const padX = Math.round(w * CROP_PADDING), padY = Math.round(h * CROP_PADDING);
  const left = Math.max(0, px - padX), top = Math.max(0, py - padY);
  const width = Math.min(w + 2 * padX, frameWidth - left);
  const height = Math.min(h + 2 * padY, frameHeight - top);
  if (!(width > 0 && height > 0)) return undefined;
  const scale = Math.min(1, MAX_CROP_DIMENSION / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
};

/** Region attrs read by the curation commands; voices share the person half. */
export type FaceNodeAttrs = {
  fileId?: string;
  confidence?: number;
  personSource?: string;
  personId?: string;
  assignLocked?: boolean;
  /** Head pose in degrees, `@archive/media/face-pose`. */
  pose?: { pitch: number; yaw: number; roll: number } | null;
  /** People a human said this face is not (`person-detach --rematch`); recognition never votes it back to them. */
  rejectedPersonIds?: string[];
  /** The crop's version (`writeFaceCrops`). */
  cropVersion?: string;
  /** On a voice: `voice`. Regions carry none. */
  embeddingType?: string;
};

/**
 * Project a region query row into the shape `person-faces` and `subcluster-faces`
 * both return. Shared so the two cannot drift: the UI keys off `facePath` and
 * hands it straight back to `person-detach`.
 *
 * The source photo is *derived* from the region path rather than looked up —
 * fetching each file node would put the caller back into 1+N. `hasFace` comes
 * from the caller's one batched `faceEmbeddingsOf`.
 */
export const faceView = (entry: { absPath: string; node: { attrs: unknown } }, hasFace: boolean): FaceView => {
  const attrs = entry.node.attrs as FaceNodeAttrs;
  return {
    // The crop is a child file node and may be absent: detect-faces only crops
    // when the image has known dimensions, it lives in the volatile tier, and an
    // older crop may be stored under another name. Callers need a fallback.
    facePath: entry.absPath,
    ...(typeof attrs.cropVersion === 'string' ? { cropVersion: attrs.cropVersion } : {}),
    hasFace,
    filePath: REGION_PATH.exec(entry.absPath)?.[1],
    fileId: attrs.fileId,
    confidence: typeof attrs.confidence === 'number' ? attrs.confidence : 0,
    personSource: attrs.personSource,
    ...(attrs.pose ? { pose: attrs.pose } : {}),
  };
};

/** One voice of a recording as the UI needs it: which recording, and a stretch to play. */
export type VoiceView = {
  voicePath: string;
  /** The recording this was heard in; absent when the node sits somewhere unexpected. */
  filePath?: string;
  fileId?: string;
  /** The voice's longest turn: the sample to play. */
  start: number;
  end: number;
  /** How long the voice speaks in the recording, and in how many turns. */
  talkSeconds: number;
  turnCount: number;
  /** Stable within its file: `speaker_0`, `speaker_1`, … */
  speaker?: string;
  personSource?: string;
  /** The recording's wall clock — what a caption shows. */
  takenAt?: string;
  takenAtUtc?: string;
  /** The recording's kind, so a player knows which rendition to fetch. */
  mimetype?: string;
  /** A video recording's storyboard, whose tiles show the voice's turn. */
  storyboard?: Storyboard;
};

/**
 * Project a speaker query row into the shape `person-voices` returns.
 *
 * The face equivalent hands back a crop URL; there is no picture of a voice, so what stands
 * in for it is the recording plus its longest turn to seek to — enough for the UI to open the
 * existing player where this person speaks, in the context of the recording it came from.
 */
export const voiceView = (entry: { absPath: string; node: { attrs: unknown } }): VoiceView => {
  const attrs = entry.node.attrs as FaceNodeAttrs & { turns?: Span[]; talkSeconds?: number; speaker?: string };
  const turns = Array.isArray(attrs.turns) ? attrs.turns : [];
  const sample = longestTurn(turns) ?? [0, 0];
  return {
    voicePath: entry.absPath,
    filePath: fileOfSpeaker(entry.absPath),
    fileId: attrs.fileId,
    start: sample[0],
    end: sample[1],
    talkSeconds: typeof attrs.talkSeconds === 'number' ? attrs.talkSeconds : 0,
    turnCount: turns.length,
    speaker: attrs.speaker,
    personSource: attrs.personSource,
  };
};

/**
 * Fill in each voice's recording: its kind, for a player to pick the rendition, its date, and a
 * video's storyboard, for a picture of the turn. By id in one read; a speaker node without a
 * `fileId` is found by the path it sits under instead. The storyboards are one more read.
 */
export async function withRecordings(vfs: Vfs, access: Access, voices: VoiceView[]): Promise<VoiceView[]> {
  const fileIds = [...new Set(voices.map((voice) => voice.fileId).filter((id): id is string => !!id))];
  const byId = await vfs.getNodesByIds(access, fileIds);
  const byPath = new Map<string, Record<string, unknown> | undefined>();
  for (const path of new Set(voices.filter((voice) => !voice.fileId && voice.filePath).map((voice) => voice.filePath!))) {
    byPath.set(path, (await vfs.get(access, path).catch(() => undefined))?.attrs as Record<string, unknown> | undefined);
  }
  for (const voice of voices) {
    const attrs = voice.fileId ? byId.get(voice.fileId)?.attrs : voice.filePath ? byPath.get(voice.filePath) : undefined;
    if (!attrs) continue;
    if (typeof attrs.mimetype === 'string') voice.mimetype = attrs.mimetype;
    if (typeof attrs.takenAt === 'string') voice.takenAt = attrs.takenAt;
    if (typeof attrs.takenAtUtc === 'string') voice.takenAtUtc = attrs.takenAtUtc;
  }
  const videos = voices.filter((voice) => voice.filePath && voice.mimetype?.startsWith('video/'));
  const sheets = await readStoryboards(vfs, access, [...new Set(videos.map((voice) => voice.filePath!))]);
  for (const voice of videos) {
    const sheet = sheets.get(voice.filePath!);
    if (sheet) voice.storyboard = sheet;
  }
  return voices;
}

/**
 * Resolve a person argument: bare ids go under `/archive/people/unknown`, which is where
 * the ids in curation workflows come from. Anything with a slash is a path.
 */
export const personPathOf = (arg: string, cwd: string): string => arg.includes('/') ? resolve(cwd, arg) : `${UNKNOWN_ROOT}/${arg}`;

/** Mark a person's automatically-assigned regions as human-confirmed. */
const promoteFaces = async (vfs: Vfs, access: Access, personId: string): Promise<number> => {
  const faces = await regionsOf(vfs, access, personId);
  let promoted = 0;
  for (const face of faces) {
    const source = (face.node.attrs as { personSource?: string }).personSource;
    if (source === undefined || source === 'manual') continue;
    await vfs.update(access, face.absPath, { attrs: { personSource: 'manual' } });
    promoted++;
  }
  return promoted;
};

export type NameFields = Pick<PersonAttrs, 'name'> & Partial<Omit<PersonAttrs, 'name'>>;

type NamedPerson = { id: string; path: string; slug: string };

/**
 * Give an unnamed person a name and move them into `/people`. A person who has a name keeps it here:
 * `person-rename` changes their slug, and `person-update` their name.
 */
export const namePerson = (
  vfs: Vfs,
  access: Access,
  personPath: string,
  fields: NameFields,
  slugOverride?: string,
): Promise<NamedPerson> => withAssignLock(() => nameUnderLock(vfs, access, personPath, fields, slugOverride));

const nameUnderLock = async (
  vfs: Vfs,
  access: Access,
  personPath: string,
  fields: NameFields,
  slugOverride?: string,
): Promise<NamedPerson> => {
  const parent = dirname(personPath);
  if (parent !== UNKNOWN_ROOT) {
    throw new Error(`${personPath}: only unnamed people under ${UNKNOWN_ROOT} can be named this way (person-rename changes the slug of a named one)`);
  }

  const node = await vfs.get<PersonNodeAttrs>(access, personPath, { follow: false });
  if (node.type !== NODE_TYPE_PERSON) throw new Error(`${personPath}: not a person node (is ${node.type})`);

  const slug = slugOverride ? slugOf('person', slugOverride) : await uniqueSlug(vfs, access, PEOPLE_ROOT, slugOf('person', fields.name));

  const path = `${PEOPLE_ROOT}/${slug}`;
  if (await vfs.exists(access, path, { follow: false })) throw new Error(`${path}: taken`);

  // null removes the key (see NodeAttrsUpdate), so a named person keeps no
  // trace of having been auto-created.
  await vfs.update(access, personPath, {
    follow: false,
    attrs: {
      ...fields,
      unnamed: null,
      origin: null,
      createdBy: null,
      representativeFaceId: null,
      createdAt: null,
    },
  });

  await moveNamed(vfs, access, 'person', personPath, path);

  // Naming is an endorsement of the grouping: a human looked at these faces and
  // said who they are. Promote them to `manual` so `face-reset`, which undoes
  // automatic runs by provenance, cannot strip the faces of a named person.
  await promoteFaces(vfs, access, node.id);

  return { id: node.id, path, slug };
};

/** The children of a person a merge moves. */
const EXPECTED_CHILDREN = new Set([
  EVENTS_DIR,
  PARENTS_DIR,
  CHILDREN_DIR,
  PARTNERS_DIR,
  SOURCES_DIR,
  PERSON_FILES_DIR,
  HOMES_DIR,
  MEASUREMENTS_DIR,
  COMMENTS_DIR,
  COVER_LINK_NAME,
]);

type MergeOptions = {
  dryRun?: boolean;
  /** Merge even when the source has what the destination cannot take: children this does not know how to move, homes the destination has with other dates, and what the caller may not write there. */
  force?: boolean;
  /** Move faces from photos taken before the destination was born too, which otherwise stay. */
  beforeBirth?: boolean;
};

export type MergeReport = {
  src: string;
  dst: string;
  /** The destination's name, for saying where the faces went or why some did not. */
  dstName: string;
  /** Faces and tags now the destination's, those in a trash or that the caller cannot reach too. */
  faces: number;
  /** Voices of recordings, which follow the person like faces do. */
  voices: number;
  events: number;
  relations: number;
  /** Other softlinks to the source — a photographer, an event's writer, an account's person — now at the destination, those in a trash or that the caller cannot reach too. */
  links: number;
  /** What still names the removed source, as it could not be changed: how many links, faces and voices, or one for all of a kind when they could not be looked for. */
  linksLeft: number;
  /** Links to the files the source person was read from, moved to the destination's `sources/`. */
  sources: number;
  /** Files and folders kept with the source person, moved to the destination's `files/`. */
  files: number;
  /** Images that end up showing the surviving person twice — reported, not fixed. */
  conflicts: number;
  /** Homes of the source that are now the destination's. Of these, the events, files, measurements and comments, what the caller may not read moves uncounted. */
  homes: number;
  /** Series of measurements moved to the destination's `measurements/`. */
  measurements: number;
  /** Comments on the source, now on the destination. */
  comments: number;
  /** Whether the source's cover is now the destination's, which had none. */
  cover: boolean;
  /**
   * Faces left on the source because their photos were taken before the destination was born
   * (ein/core#1587): the source keeps them and is not removed.
   */
  beforeBirth: string[];
  /** How many such faces there are that the caller cannot reach, which keep the source too. Counted only when it would otherwise have been removed. */
  beforeBirthUnseen: number;
  /** Such faces in a trash, which do not keep the source: how many are left without a person, its removal having left nobody to hold them. */
  facesFreed: number;
  /** The destination's birth date, which `beforeBirth` is measured against. */
  born: string | null;
  /** What of the source the destination did not take, as `child` or `folder/child`: removed with the source, or still on it when it is kept. */
  skippedChildren: string[];
  deleted: boolean;
  dryRun: boolean;
};

/** The softlinks at `path` that `access` reaches, by id, with `trashed` those in a trash too, but relation halves: they carry a peer path, so they are recreated as pairs. */
const plainLinksTo = async (vfs: Vfs, access: Access, path: string, trashed: boolean): Promise<Map<string, string>> => {
  // A link under two folders is found at each path it has; it is changed once.
  const links = new Map<string, string>();
  for (const link of await vfs.findLinks(access, path, LINK_LIMIT, { trashed })) {
    if (!(link.node.attrs as { relation?: unknown }).relation) links.set(link.id, link.absPath);
  }
  return links;
};

/** Point the softlinks at `from` that `access` reaches, with `trashed` those in a trash too, to `to`: how many did, and how many could not be changed. */
const repointLinks = async (vfs: Vfs, access: Access, from: string, to: string, trashed = false): Promise<{ changed: number; refused: number }> => {
  const paths = [...(await plainLinksTo(vfs, access, from, trashed)).values()];
  if (paths.length === 0) return { changed: 0, refused: 0 };
  const written = await vfs.updateEach(access, paths.map((ref) => ({ ref, readlink: true, props: { softlink: to } })));
  const refused = written.filter((outcome) => outcome.status === 'rejected').length;
  // A link to a hidden person is hidden with them, and one to a person who is not is anyone's.
  await matchLinkAccess(vfs, [to]);
  return { changed: paths.length - refused, refused };
};

/** Why a face or voice is not written: it no longer names who it was found by. */
class NotTheirs extends Error {}

/**
 * The faces, tags and voices that name the person `fromId` and that `access` reaches, those in a
 * trash too, at each path they have: `early` are the faces on photos from before `to` was born,
 * none with `beforeBirth`, and `seen` the voices whose lip-sync match names `fromId`.
 */
const heldBy = async (vfs: Vfs, access: Access, fromId: string, to: { attrs: PersonNodeAttrs }, beforeBirth: boolean) => {
  const naming = (type: string, ref: 'personId' | 'asdPersonId') =>
    vfs.query(access, { types: [type], where: [{ ref, op: 'eq', value: fromId }], trashed: true, limit: FACE_QUERY_LIMIT });
  const regions = (await naming(REGION_TYPE, 'personId')).map((region) => ({ id: region.id, path: region.absPath, attrs: region.node.attrs as { fileId?: unknown } }));
  const early = new Set(beforeBirth ? [] : await facesBeforeBirth(vfs, access, to.attrs, regions));
  return { regions, early, voices: await naming('embedding', 'personId'), seen: await naming('embedding', 'asdPersonId') };
};

/** How many nodes there are among `entries`, one under two folders being found at each path. */
const countNodes = (entries: readonly { id: string }[]): number => new Set(entries.map(({ id }) => id)).size;

/**
 * Hand the faces, tags and voices that still name the person `fromId`, who is gone, on to `to`:
 * those in a trash, which name somebody again once restored, and with an `access` that reaches them
 * those the caller of a merge does not. A face on a photo from before `to` was born is somebody
 * else's, and as nobody is left to keep it, it is left without a person and open to recognition
 * (`freed`), unless `beforeBirth`. Returns how many changed, and how many could not be.
 */
const repointHeld = async (
  vfs: Vfs,
  access: Access,
  fromId: string,
  to: { id: string; attrs: PersonNodeAttrs },
  beforeBirth: boolean,
): Promise<{ faces: number; voices: number; freed: number; refused: number }> => {
  const { regions, early, voices, seen } = await heldBy(vfs, access, fromId, to, beforeBirth);
  const theirs = { personId: to.id, personSource: 'manual', personAssignedAt: new Date().toISOString().replace(/\.\d+Z$/, 'Z') };
  const nobodys = { personId: null, personSource: null, personConfidence: null, personAssignedAt: null, assignLocked: null };
  const change = (ref: string, key: 'personId' | 'asdPersonId', attrs: Record<string, string | null>) => ({
    ref,
    follow: false,
    attrs,
    // One under two folders is found at each path, and somebody may have decided on it since.
    guard: (node: { attrs: unknown }) => {
      if ((node.attrs as Record<string, unknown>)[key] !== fromId) throw new NotTheirs();
    },
  });
  const written = await vfs.updateEach(access, [
    ...regions.map((region) => change(region.path, 'personId', early.has(region) ? nobodys : theirs)),
    ...voices.map((voice) => change(voice.absPath, 'personId', theirs)),
    ...seen.map((voice) => change(voice.absPath, 'asdPersonId', { asdPersonId: to.id })),
  ]);
  const changed = (from: number, count: number) => written.slice(from, from + count).filter((outcome) => outcome.status === 'fulfilled').length;
  const freed = regions.filter((region, i) => early.has(region) && written[i].status === 'fulfilled').length;
  return {
    faces: changed(0, regions.length) - freed,
    voices: changed(regions.length, voices.length),
    freed,
    refused: written.filter((outcome) => outcome.status === 'rejected' && !(outcome.reason instanceof NotTheirs)).length,
  };
};

/**
 * Fold `srcPath` into `dstPath`; the destination survives.
 *
 * This is the other half of automatic recognition: when it splits one person
 * across two identities, or a cluster turns out to be someone already named,
 * merging is the correction. Faces are re-pointed by id, so nothing has to know
 * where they live.
 *
 * Relations are recreated on the destination rather than moved, because each is
 * a *pair* of softlinks whose peer records an absolute path — moving one half
 * would leave the other pointing at a person who no longer exists. Every other
 * softlink to the source is re-pointed at the destination: those the
 * caller reaches first, and once the source is removed the rest, in a trash or out of the caller's
 * reach, which would lead nowhere. So are the faces and voices there. A source that is kept keeps the rest.
 *
 * Faces on photos from before the destination was born keep the source, those the caller cannot reach
 * too: they are said how many, not where. One in a trash does not.
 */
export const mergePersons = (
  vfs: Vfs,
  access: Access,
  srcPath: string,
  dstPath: string,
  opts: MergeOptions = {},
): Promise<MergeReport> => {
  const merge = () => mergeUnderLock(vfs, access, srcPath, dstPath, opts);
  return opts.dryRun ? merge() : withAssignLock(merge);
};

const mergeUnderLock = async (
  vfs: Vfs,
  access: Access,
  srcPath: string,
  dstPath: string,
  opts: MergeOptions,
): Promise<MergeReport> => {
  const dryRun = !!opts.dryRun;

  const src = await vfs.get<PersonNodeAttrs>(access, srcPath, { follow: false });
  const dst = await vfs.get<PersonNodeAttrs>(access, dstPath, { follow: false });
  if (src.id === dst.id) throw new Error('cannot merge a person into themselves');
  for (const [path, node] of [[srcPath, src], [dstPath, dst]] as const) {
    if (node.type !== NODE_TYPE_PERSON) throw new Error(`${path}: not a person node (is ${node.type})`);
  }

  // Children this does not know how to move would be silently dropped with the
  // source, so refuse rather than lose them.
  const unexpected = async () =>
    (await vfs.children(reachingAll(access), srcPath, { follow: false }))
      .filter(({ name }) => !EXPECTED_CHILDREN.has(name))
      .map(({ name, node }) => verifyAccess(access, node.props, 'r') ? name : 'something you may not see');
  const skippedChildren = await unexpected();
  if (skippedChildren.length > 0 && !opts.force) {
    throw new Error(`${srcPath}: unexpected children (${skippedChildren.join(', ')}) — pass --force to merge anyway`);
  }
  // --- what moves, and whether it may: nothing is changed before this has passed ---
  // Those on photos from before the destination was born are somebody else, unless told otherwise. A
  // face may be open to the caller and its photo's date not.
  const all = (await regionsOf(vfs, access, src.id)).map((face) => ({ ...face, path: face.absPath, attrs: face.node.attrs as { fileId?: unknown } }));
  const early = new Set<(typeof all)[number]>(opts.beforeBirth ? [] : await facesBeforeBirth(vfs, reachingAll(access), dst.attrs, all));
  const faces = all.filter((face) => !early.has(face));
  let plan = await planHoldings(vfs, access, srcPath, dstPath, early.size > 0);
  // Looked for once the plan has shown that the caller may remove the source, as their number is for nobody else.
  let earlyUnseen = 0;
  if (early.size === 0 && !opts.beforeBirth) {
    const reached = new Set(all.map((face) => face.id));
    const unseen = (await regionsOf(vfs, reachingAll(access), src.id))
      .filter((face) => !reached.has(face.id))
      .map((face) => ({ id: face.id, path: face.absPath, attrs: face.node.attrs as { fileId?: unknown } }));
    earlyUnseen = countNodes(await facesBeforeBirth(vfs, reachingAll(access), dst.attrs, unseen));
    if (earlyUnseen > 0) plan = await planHoldings(vfs, access, srcPath, dstPath, true);
  }
  const keepsSource = early.size + earlyUnseen > 0;
  if (plan.untaken.length > 0 && !opts.force) {
    throw new Error(
      `${srcPath}: ${
        plan.untaken.join(', ')
      } cannot move to ${dstPath} — correct that first (person-set-home --update for the dates of a home), or pass --force to merge without`,
    );
  }
  skippedChildren.push(...plan.untaken, ...(plan.coverLeft ? [COVER_LINK_NAME] : []));

  const report: MergeReport = {
    src: srcPath,
    dst: dstPath,
    dstName: dst.attrs.name ?? basename(dstPath),
    faces: 0,
    voices: 0,
    ...plan.counts,
    relations: 0,
    links: 0,
    linksLeft: 0,
    sources: 0,
    conflicts: 0,
    cover: plan.cover !== undefined,
    beforeBirth: [...early].map((face) => face.path),
    beforeBirthUnseen: earlyUnseen,
    facesFreed: 0,
    born: typeof dst.attrs.born === 'string' ? dst.attrs.born : null,
    skippedChildren,
    deleted: false,
    dryRun,
  };

  // --- faces: the bulk of it, and the reason merge exists ---
  const dstFiles = new Set(
    (await regionsOf(vfs, access, dst.id))
      .map((f) => (f.node.attrs as { fileId?: string }).fileId)
      .filter((f): f is string => !!f),
  );

  for (const face of faces) {
    if (dstFiles.has((face.node.attrs as { fileId?: string }).fileId ?? '')) report.conflicts++;
    report.faces++;
    if (dryRun) continue;
    // personSource 'manual': a human decided this, so no later automatic pass
    // may second-guess it.
    await vfs.update(access, face.absPath, {
      attrs: { personId: dst.id, personSource: 'manual', personAssignedAt: new Date().toISOString().replace(/\.\d+Z$/, 'Z') },
    });
  }

  // --- voices: a merged person keeps every recording they are heard in ---
  const voices = await voicesOf(vfs, access, src.id);
  for (const voice of voices) {
    report.voices++;
    if (dryRun) continue;
    await vfs.update(access, voice.absPath, {
      attrs: { personId: dst.id, personSource: 'manual', personAssignedAt: new Date().toISOString().replace(/\.\d+Z$/, 'Z') },
    });
  }

  // A voice whose face was recognised as the source was seen saying the words of the destination.
  if (!dryRun) await moveSeenSpeaking(vfs, access, src.id, dst.id);

  // --- sources: the files that describe the source person describe the destination ---
  if (dryRun) report.sources = (await readSources(vfs, access, srcPath)).length;
  else report.sources = await moveSources(vfs, access, srcPath, dstPath);

  // --- events, files, measurements, comments, homes and the cover ---
  if (!dryRun) await moveHoldings(vfs, access, plan);

  // --- relations ---
  const RELATION_DIRS = [
    { dir: PARENTS_DIR, peerDir: CHILDREN_DIR },
    { dir: CHILDREN_DIR, peerDir: PARENTS_DIR },
    { dir: PARTNERS_DIR, peerDir: PARTNERS_DIR },
  ];
  for (const { dir, peerDir } of RELATION_DIRS) {
    for (const entry of await readRelationDir(vfs, access, srcPath, dir)) {
      if (!entry.target) continue;
      const peerName = basename(entry.target);
      const dstName = basename(dstPath);
      const alreadyThere = await vfs.exists(access, `${dstPath}/${dir}/${peerName}`, { follow: false });

      // A parent edge that would make the destination their own ancestor.
      const cycle = dir === PARENTS_DIR
        ? await wouldCreateCycle(makeCtx(vfs, access), dstPath, entry.target)
        : dir === CHILDREN_DIR
        ? await wouldCreateCycle(makeCtx(vfs, access), entry.target, dstPath)
        : false;

      if (!alreadyThere && !cycle) {
        report.relations++;
        if (!dryRun) {
          await createRelationPair(vfs, access, {
            aLink: `${dstPath}/${dir}/${peerName}`,
            aTarget: entry.target,
            bLink: `${entry.target}/${peerDir}/${dstName}`,
            bTarget: dstPath,
            kind: entry.kind,
            from: entry.from,
            to: entry.to,
          });
        }
      }
      if (!dryRun) await removeRelationPair(vfs, access, entry.linkPath).catch(() => {});
    }
  }

  // --- links: whatever else points at the source follows it to the destination ---
  if (dryRun) {
    // What is out of reach or in a trash follows when the source goes, which the plan has shown that the caller may remove.
    report.links = (await plainLinksTo(vfs, keepsSource ? access : reachingAll(access), srcPath, !keepsSource)).size;
    if (!keepsSource) {
      const counted = new Set([...all, ...voices].map(({ id }) => id));
      const held = await heldBy(vfs, reachingAll(access), src.id, dst, !!opts.beforeBirth);
      const rest = held.regions.filter(({ id }) => !counted.has(id));
      report.facesFreed = countNodes(rest.filter((region) => held.early.has(region)));
      report.faces += countNodes(rest) - report.facesFreed;
      report.voices += countNodes(held.voices.filter(({ id }) => !counted.has(id)));
    }
  } else {
    const { changed, refused } = await repointLinks(vfs, access, srcPath, dstPath);
    if (refused > 0) throw new Error(`${srcPath}: ${refused} of the links to it could not be changed`);
    report.links = changed;
  }

  if (!dryRun && keepsSource) {
    // The source still holds the faces that stayed: it is kept, with a representative of its own.
    await releasePerson(vfs, access, src.id, new Set(faces.map((face) => face.node.id)));
  } else if (!dryRun) {
    // What was put on the source since it was read follows, or keeps it: nobody was told that it would go.
    const late = await planHoldings(vfs, access, srcPath, dstPath, false);
    const unsaid = [...await unexpected(), ...late.untaken].filter((child) => !skippedChildren.includes(child));
    if (unsaid.length > 0) throw new Error(`${srcPath}: ${unsaid.join(', ')} came while it was being merged, so it is kept — all else has moved`);
    await moveHoldings(vfs, access, late);
    for (const key of ['events', 'files', 'measurements', 'comments', 'homes'] as const) report[key] += late.counts[key];

    await vfs.unlink(access, srcPath, dirname(srcPath), { recursive: true });
    report.deleted = true;
    // Having removed the source is the right to re-point what the caller may not see or change. The
    // merge is made, so what fails is only counted: where it is, the caller may not be allowed to know.
    const rest = await repointLinks(vfs, reachingAll(access), srcPath, dstPath, true).catch(() => ({ changed: 0, refused: 1 }));
    report.links += rest.changed;
    const held = await repointHeld(vfs, reachingAll(access), src.id, dst, !!opts.beforeBirth).catch(() => ({ faces: 0, voices: 0, freed: 0, refused: 1 }));
    report.faces += held.faces;
    report.voices += held.voices;
    report.facesFreed = held.freed;
    report.linksLeft = rest.refused + held.refused;
    await repointFormerUsers(vfs, srcPath, dstPath).catch(() => report.linksLeft++);
  }

  return report;
};
