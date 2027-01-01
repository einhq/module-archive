/**
 * VFS mutation -> media domain fact.
 *
 * The single place that decides what counts as a fact worth acting on. A fact is
 * a projection of VFS state, never a record of "a step finished", which is what
 * lets the same rules serve both the live bridge and the reconciler: replaying
 * them over an existing tree produces exactly the events that would have fired
 * had nothing been missed.
 *
 * Rules read the node fresh rather than trusting event payloads, so they are
 * safe to re-run and correct under at-least-once delivery. The one exception is a
 * removal, read off the attrs the deleted event carries because nothing is left
 * to read. Emitting a fact twice
 * is harmless — the pipeline's `skipIf` and one-instance-per-node absorb it.
 */

import { FINGERPRINTED_AT_ATTR } from '@media/fingerprints';
import { FACE_EMBEDDING_TYPE, FACE_MODEL, FACE_PROFILE_EMBEDDING_TYPE, FACES_AGAIN_ATTR, MACHINE_SOURCES, REGION_TYPE } from '@archive/media/regions';
import { VOICE_EMBEDDING_TYPE, VOICES_AGAIN_ATTR, VOICES_BY_ATTR } from '@archive/media/speakers';
import { RENDITION_FACTS, TEXT_FACTS } from '@media/facts';
import { RESTORABLE } from '@media/damage';
import { weatherOwed } from '@archive/weather/photo';
import {
  deriveForExif as extractedFacts,
  deriveForFile as fileFacts,
  FILE_FACTS,
  type FileRuleContext,
  isIndexableMedia,
  isMediaPath,
  type NodeSnapshot,
  type VfsEventInput,
} from '@media/file-rules';
import type { AttrCondition, DomainEvent } from '@ein/client';
import { isTrashPath } from '@ein/paths';

// The media module's, which the archive's rules and the staging rules read as their own.
export { isIndexableMedia };
export type { NodeSnapshot, VfsEventInput };

/**
 * File-node attr: when `exif-interpret` last read what the file's metadata means in the archive —
 * its capture time and place — written last, which this bridge announces as
 * `media.metadata.interpreted`.
 */
export const INTERPRETED_AT_ATTR = 'interpretedAt';

/**
 * The conditions of media whose metadata is read while what it means is still to be made out: it
 * has no capture time, and nobody can say yet that it lacks one. A file nothing can decode, or one
 * dated some other way, is not waiting. `awaitsInterpreting` is the same of one file's attrs.
 */
export const AWAITS_INTERPRETING: AttrCondition[] = [
  { ref: 'indexedAt', op: 'exists' },
  ...[INTERPRETED_AT_ATTR, 'takenAtUtc', 'undecodable'].map((ref) => ({ ref, op: 'missing' as const })),
];

/** Whether a file with `attrs` is one of `AWAITS_INTERPRETING`. */
export const awaitsInterpreting = (attrs: Record<string, unknown>): boolean =>
  attrs.indexedAt != null && [INTERPRETED_AT_ATTR, 'takenAtUtc', 'undecodable'].every((name) => attrs[name] == null);

const MEDIA_EVENT_SOURCE = 'archive-bridge';

/** Facts the bridge produces. */
export const MEDIA_EVENTS = {
  // The facts of a media file itself, which the media module's bridge announces (`@media/file-rules`).
  fileDiscovered: FILE_FACTS.discovered,
  fileContentChanged: FILE_FACTS.contentChanged,
  fileRemoved: FILE_FACTS.removed,
  fileTurned: FILE_FACTS.turned,
  metadataExtracted: FILE_FACTS.metadataExtracted,
  /** A transcript is written; the media module's bridge announces it (`@media/facts`). */
  transcriptGenerated: TEXT_FACTS.transcriptGenerated,
  /**
   * What a file's metadata means in the archive is read: `exif-interpret` wrote its capture time
   * and place and, last, `interpretedAt`. Only on the write that changed it. Starts the archive's
   * analysis: faces and the camera link.
   */
  metadataInterpreted: 'media.metadata.interpreted',
  renditionsMade: FILE_FACTS.renditionsMade,
  /** A file's renditions are missing or stale; the media module's `renditions-scan` announces it. */
  renditionsStale: RENDITION_FACTS.stale,
  /** `<file>/position` exists. Subject is the position node. */
  positionAvailable: 'media.position.available',
  /**
   * A photo with a point and a capture time has no weather, or weather read for another time
   * (`@archive/weather/photo`). The reconciler's gap. Subject is the position node.
   */
  weatherOwed: 'media.weather.owed',
  /** One face found. Subject is the face's region. Nothing here waits for it: it is for automations and pipelines of an installation's own. */
  faceDetected: 'media.face.detected',
  /**
   * Face detection has finished for an image, including a zero-face result, or for a video, on
   * the write that finished it: every face is there, so who each is gets decided for the file as
   * a whole. A video's `data.speakersAt` says whether its voices are there yet. In the bulk lane
   * when the file's faces were detected before (`FACES_AGAIN_ATTR`).
   */
  facesCompleted: 'media.faces.completed',
  /** Faces of a file waited for it to be no longer hidden, and its mode changed. Subject is the file. */
  facesUnhidden: 'media.faces.unhidden',
  /**
   * A recording's voices are written (`speakersAt` on the file), or one of them waited for the
   * recording to be no longer hidden and its mode changed. Subject is the file: who each voice is
   * gets decided once per recording, not once per turn. In the bulk lane when its voices were
   * found before (`VOICES_AGAIN_ATTR`).
   */
  speakersDetected: 'media.speakers.detected',
  /**
   * A face region of a video with voices changed person: a voice seen speaking with it may be
   * someone else now. Subject is the video, whose voices are decided together. In the bulk lane
   * when recognition gave the person to a face of a video detected again.
   */
  speakersFaceChanged: 'media.speakers.face-changed',
  /**
   * A recording with speech in its transcript has no voices: never voiceprinted. The reconciler's
   * gap.
   */
  speakersMissing: 'media.speakers.missing',
  /**
   * A recording's voices were found by other voice models than EMS runs now (`voicesBy`). Its own
   * fact because the voice pipeline's ordinary trigger skips every file that has `speakersAt`.
   */
  speakersStale: 'media.speakers.stale',
  /**
   * A scan whose damage was never read (`find-damage`), or read by another method than EMS reads
   * with now (`damageBy`): a digitized picture EMS's restoration ops take. The reconciler's gap.
   */
  damageMissing: 'media.damage.missing',
  /**
   * A photo or video's faces were found by other face models than EMS runs now (`facesBy`). Its
   * own fact because the face pipelines' ordinary trigger skips every file that has `facesAt`.
   */
  facesStale: 'media.faces.stale',
  /** A photo's faces were detected by an archive that left profiles out (`FACES_PROFILES_ATTR`); `face-profiles-repair` says it. */
  facesProfilesOwed: 'media.faces.profiles-owed',
  /**
   * The set of media an album holds, or what is known about a member's location in it, changed.
   * Subject is the **album** node — the one fact here whose subject is an aggregate rather than
   * a file. A member attached or detached, a member's capture time arriving or moving, a
   * member's fingerprint landing, who reads a member changing (made hidden, or not any more):
   * all of them make the album's stacks and denormalised span answers about a member set the
   * album no longer has, and the pipeline behind this fact recomputes both. It is deliberately over-eager (a cover link counts as an attachment) —
   * both commands no-op on an unchanged input signature, so a spurious fact costs one listing.
   */
  albumMembersChanged: 'media.album.members-changed',
  /**
   * A media file's duplicate findings may be wrong: a staged file arrived in its inbox from
   * elsewhere, or a library file arrived that staged files may copy. Subject is the file, or a
   * directory that moved in whole, whose files `duplicates --record` then takes one by one.
   * Derived by `@archive/staging/facts`.
   */
  duplicatesStale: 'media.duplicates.stale',
} as const;

/**
 * VFS routing keys the bridge must bind to see every mutation these rules care
 * about. Deliberately narrow — this is what keeps the bridge off the firehose.
 */
export const MEDIA_BRIDGE_ROUTING_KEYS = [
  'system.vfs.file.created',
  'system.vfs.file.updated',
  'system.vfs.position.created',
  'system.vfs.embedding.created',
  // A face's person changing: about one write per face. Any other write to a region is dropped on
  // the names the event carries; a person change costs one read of the file.
  'system.vfs.media-region.updated',
  // Album membership. `child-attached` / `child-detached` carry the parent, so an album's own
  // level is exactly these two keys and nothing else on the system publishes on them.
  'system.vfs.album.child-attached',
  'system.vfs.album.child-detached',
  // Who gets into an album changing. Any other write to an album is dropped on what the event carries.
  'system.vfs.album.updated',
  // An imported album keeps its media in a lone `files/` directory, and that is a plain
  // `directory`. Its detach key is bound — the name test on the path is free, and the churn
  // behind it (pipeline instances being pruned, derivatives being cleared) is bounded and
  // periodic. Its attach key is deliberately NOT bound: `directory.child-attached` fires for
  // every thumbnail, every metadata child and every pipeline instance node of every file the
  // crawl touches, which is the firehose the narrow list exists to stay off. Attachment into
  // `files/` is seen from the child's side instead: `file.created` (already bound) and
  // `file.moved`. What that misses is a hard link into `files/` (`ln`, no `created`), which is
  // left to the reconciling sweep.
  'system.vfs.directory.child-detached',
  'system.vfs.file.moved',
];

/** The lone media child of an imported album; membership there is membership of the album. */
const FILES_DIR_NAME = 'files';
/** Attrs whose change moves a member's location in an album's span and stacks. */
const CAPTURE_TIME_ATTRS = ['takenAt', 'takenAtUtc'];
/** Only images get a face-detection marker, so only images can be missing one. */
const IMAGE_MIMETYPE = /^image\//;
/** A photo or a video: what faces are found in. */
const PICTURE_MIMETYPE = /^(image|video)\//;

/** Everything a rule needs from the VFS, so the rules stay testable in isolation. */
export type RuleContext = FileRuleContext & {
  /** Child names of a directory, empty when it does not exist. Reconciler only. */
  childNames?(path: string): Promise<string[]>;
  /**
   * Paths of every directory holding the file at `filePath` — by hard link (every path the id
   * resolves to) and by softlink (every link whose target is the file). The album fact needs
   * the containers a member sits in, and a file's own path names only one of them. Bridge
   * only: the reconciler's album pass is the sweep, not a replay of these facts.
   */
  containersOf?(filePath: string, nodeId: string): Promise<string[]>;
  /**
   * The face regions and voices of the file at `filePath` that wait for it to be no longer hidden
   * (`awaitsUnhide`, `@archive/media/regions` and `@archive/media/speakers`). Bridge only.
   */
  awaitingUnhideIn?(filePath: string): Promise<{ path: string; node: NodeSnapshot }[]>;
  /**
   * Whether a sidecar not yet paired with its file (`@archive/media/sidecars`) lies within the
   * folder at `path`. Bridge only: a media file landing beside one is what it may pair with.
   */
  unpairedSidecarsIn?(path: string): Promise<boolean>;
  /**
   * Whether a file within the folder at `path` waits for a file named `name` to file as its version
   * (`pendingVersions`, `@archive/media/sidecars`). Bridge only: such a file landing after its
   * picture's sidecar was paired is what files it.
   */
  pendingSourceIn?(path: string, name: string): Promise<boolean>;
  /**
   * The face models EMS runs now (`generations()` in `@ems/client`). A detected file whose
   * `facesBy` names others, or none, has its faces detected again: their vectors are in another
   * space. Only when EMS runs the models recognition is tuned for (`FACE_MODEL`), since a
   * re-detection with any others stores nothing. Undefined when EMS cannot be asked, which disables
   * the check: the value has to come from the side that detects, or a stale literal here would mark
   * every file stale forever.
   */
  faceGeneration?: string;
  /**
   * What EMS reads damage with now (`generations().damage`). A scan whose `damageBy` names another
   * is read again. Undefined when EMS cannot be asked, which leaves the read ones alone.
   */
  damageGeneration?: string;
  /**
   * The voice models EMS runs now (`generations().voiceprint`). A recording whose `voicesBy` names
   * others, or none, is diarized again. Undefined when EMS cannot be asked, which disables the check.
   */
  voiceGeneration?: string;
  /**
   * Whether `CFG_WEATHER` lets photos be given their weather. Undefined or false disables the
   * check: a photo is owed nothing while no lookup may be made.
   */
  weather?: boolean;
};

const parentOf = (path: string): string => path.slice(0, path.lastIndexOf('/')) || '/';
const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

const str = (value: unknown): string | undefined => (typeof value === 'string' && value ? value : undefined);
const num = (value: unknown): number | undefined => (typeof value === 'number' ? value : undefined);

/** The lane of a fact about something found again in an old file, which nobody waits for: behind what new files start. */
const laneWhen = (again: boolean): Pick<DomainEvent, 'lane'> => (again ? { lane: 'bulk' } : {});

/** `media.speakers.detected` for the recording at `filePath`. */
const speakersFact = (filePath: string, file: NodeSnapshot, now: number): Omit<DomainEvent, 'id'> => ({
  type: MEDIA_EVENTS.speakersDetected,
  subject: filePath,
  nodeId: file.id,
  time: now,
  source: MEDIA_EVENT_SOURCE,
  data: { mimetype: str(file.attrs.mimetype) ?? '', speakersAt: str(file.attrs.speakersAt) ?? '', speakerCount: num(file.attrs.speakerCount) ?? 0 },
});

/**
 * The fact `voiceprint-file` announces by writing `speakersAt` on the file, which it does last.
 * Only on the write that changed it, so every later attr write to the file stays quiet.
 */
function deriveSpeakersDetected(event: VfsEventInput, file: NodeSnapshot, now: number): Omit<DomainEvent, 'id'>[] {
  if (!str(file.attrs.speakersAt) || event.type !== 'updated' || !(event.changedAttrs ?? []).includes('speakersAt')) return [];
  return [{ ...speakersFact(event.path, file, now), ...laneWhen(file.attrs[VOICES_AGAIN_ATTR] === true) }];
}

/**
 * The fact revealed by detect-faces' final update of the source file: the write that set
 * `facesAt`. Any other update — another attr, or who may read the file — found no faces, and
 * announcing it would start everything hanging off the fact again for each picture a chgrp or an
 * access change walks over. A video's needs the attrs named, since what follows it (the voices tied
 * to its faces) asks EMS.
 */
function deriveFacesCompleted(
  event: VfsEventInput,
  file: NodeSnapshot,
  now: number,
): Omit<DomainEvent, 'id'>[] {
  const mimetype = str(file.attrs.mimetype) ?? '';
  const facesAt = str(file.attrs.facesAt);

  if (!isIndexableMedia(file) || !PICTURE_MIMETYPE.test(mimetype) || !facesAt) return [];
  const video = !IMAGE_MIMETYPE.test(mimetype);
  if (video && !(event.changedAttrs ?? []).includes('facesAt')) return [];
  if (event.type === 'updated' && event.changedAttrs !== undefined && !event.changedAttrs.includes('facesAt')) return [];

  return [{
    type: MEDIA_EVENTS.facesCompleted,
    subject: event.path,
    nodeId: file.id,
    time: now,
    source: MEDIA_EVENT_SOURCE,
    ...laneWhen(file.attrs[FACES_AGAIN_ATTR] === true),
    data: {
      filePath: event.path,
      mimetype,
      facesAt,
      faceCount: num(file.attrs.faceCount) ?? 0,
      ...(video ? { speakersAt: str(file.attrs.speakersAt) ?? '' } : {}),
    },
  }];
}

/** Region attrs that decide whom a voice seen speaking with the face votes for. */
const REGION_PERSON_ATTRS = ['personId', 'assignLocked', 'rejectedPersonIds'];

/**
 * The fact a face region's person changing reveals about a video's voices. Only a video that has
 * voices: the voices tied to the face are decided again where the face now disagrees with them
 * (@archive/media/speaker-assign).
 *
 * A region removed is no fact: `detect-faces` replacing a video's regions announces
 * `media.faces.completed`, which ties the voices to the new ones, and a face a person removes by
 * hand leaves the voices as they were decided.
 */
async function deriveForRegion(event: VfsEventInput, ctx: RuleContext, now: number): Promise<Omit<DomainEvent, 'id'>[]> {
  if (event.type !== 'updated' || !(event.changedAttrs ?? []).some((name) => REGION_PERSON_ATTRS.includes(name))) return [];
  const regionsDir = parentOf(event.path);
  if (nameOf(regionsDir) !== 'regions') return [];
  const filePath = parentOf(regionsDir);
  if (isTrashPath(filePath)) return [];
  const file = await ctx.getNode(filePath);
  const mimetype = str(file?.attrs.mimetype) ?? '';
  if (!file || !mimetype.startsWith('video/') || !str(file.attrs.speakersAt)) return [];
  // A person's correction is waited for, whenever the face was found.
  const again = file.attrs[FACES_AGAIN_ATTR] === true && MACHINE_SOURCES.has(str((await ctx.getNode(event.path))?.attrs.personSource) ?? '');
  return [{
    type: MEDIA_EVENTS.speakersFaceChanged,
    subject: filePath,
    nodeId: file.id,
    time: now,
    source: MEDIA_EVENT_SOURCE,
    ...laneWhen(again),
    data: { mimetype, regionPath: event.path },
  }];
}

/**
 * Facts for a file the bridge may have missed *after* indexing started — it has
 * EXIF, but some later stage never ran (the bridge was down, or the stage did
 * not exist yet when the file was indexed).
 *
 * Re-emitting `media.metadata.extracted` restarts the whole fan-out; every
 * pipeline hanging off it has its own `skipIf`, so the stages already done skip
 * at trigger time without creating an instance. Reconciler only — the bridge
 * derives this from the exif node's own event.
 */
export async function deriveGaps(
  filePath: string,
  ctx: RuleContext,
  now: number,
  node?: NodeSnapshot,
): Promise<Omit<DomainEvent, 'id'>[]> {
  const file = node ?? await ctx.getNode(filePath);

  if (!file || !isIndexableMedia(file)) return [];

  const exif = await ctx.getNode(`${filePath}/metadata/exif`);

  // Not indexed at all, or indexed against different bytes — that is discovery's
  // job, not a gap.
  if (!exif?.attrs.indexedAt) return [];

  const metadataChildren = (await ctx.childNames?.(`${filePath}/metadata`)) ?? [];
  // `detect-faces` writes `facesAt` in both of its exit paths, including on a photo with nobody
  // in it, so its absence means the step never ran — which a `regions/` directory would not say,
  // since the legacy importer writes one at import time. Images only: a video gets the marker
  // too, but one without it is not announced again — sampling every video of an archive is hours
  // of card time, and an import detects its videos' faces as it indexes them (ein/core#410).
  const missingFaces = IMAGE_MIMETYPE.test(str(file.attrs.mimetype) ?? '') && !str(file.attrs.facesAt);

  const events: Omit<DomainEvent, 'id'>[] = [];

  // A re-emit re-opens a whole fan-out and each pipeline's own `skipIf` drops the stages already
  // done, so this predicate wants a term per pipeline hanging off the fact: the media module's
  // `media.metadata.extracted` for a file whose metadata the archive never read (then interpreting
  // it starts the rest), and the archive's `media.metadata.interpreted` for its own analysis,
  // faces. A stage it does not ask about is a stage nothing ever re-announces — and a guard like
  // `skipIfAttr: facesAt` cannot rescue a pipeline nobody announces, it only skips one that is
  // (ein/core#140).
  //
  // What describes the file has no term here: renditions, picture vectors, fingerprints, text,
  // transcripts and text vectors are found by their markers, in every tree, by the media module's
  // scans, each gap a fact of its own that only its pipelines take.
  //
  // `media-camera` deliberately has no term and must not get one: `camera-link` writes nothing
  // when the registry holds no match, so "no `cameraPath`" cannot tell a link that never ran
  // from one that ran and found nothing. Most files in an archive come from cameras nobody has
  // registered, so a term here would republish most of the corpus on every scan and starve the
  // real gaps. That pipeline is swept from the other side instead, where the registry is what
  // changed and an indexed equality answers it: `camera-relink <camera>`, or `--all` over the
  // whole registry.
  //
  // A source nothing can decode is excluded: `exif-extract` records why on the file node and
  // every step downstream skips on it, so re-announcing republishes the same file on every scan
  // without ever closing the gap.
  const undecodable = Boolean(str(file.attrs.undecodable));
  const isImage = IMAGE_MIMETYPE.test(str(file.attrs.mimetype) ?? '');
  const interpreted = str(file.attrs[INTERPRETED_AT_ATTR]) !== undefined;

  if (!undecodable && !interpreted) {
    events.push(...(await extractedFacts(`${filePath}/metadata/exif`, ctx, now)).map((fact) => ({ ...fact, source: MEDIA_EVENT_SOURCE })));
  } else if (!undecodable && missingFaces) {
    const fact = await interpretedFact(filePath, file, ctx, now);
    if (fact) events.push(fact);
  }

  // Voices are read off the transcript, which every audio and video file gets, a silent one an
  // empty cue list.
  const transcript = !isImage && !undecodable && metadataChildren.includes('transcript') ? await ctx.getNode(`${filePath}/metadata/transcript`) : undefined;

  // A recording whose transcript heard speech and that has no speakers.
  if (transcript?.attrs.speech === true && !str(file.attrs.speakersAt)) {
    events.push({
      type: MEDIA_EVENTS.speakersMissing,
      subject: filePath,
      nodeId: file.id,
      time: now,
      source: MEDIA_EVENT_SOURCE,
      data: { mimetype: str(file.attrs.mimetype) ?? '' },
    });
  }

  // One whose voices were found by other voice models than EMS runs now. In the bulk lane: nobody
  // waits on voices made again, and a whole archive's are hours of the card.
  if (ctx.voiceGeneration && transcript?.attrs.speech === true && str(file.attrs.speakersAt)) {
    const voicesBy = str(file.attrs[VOICES_BY_ATTR]);
    if (voicesBy !== ctx.voiceGeneration) {
      events.push({
        type: MEDIA_EVENTS.speakersStale,
        subject: filePath,
        nodeId: file.id,
        time: now,
        source: MEDIA_EVENT_SOURCE,
        lane: 'bulk',
        data: { mimetype: str(file.attrs.mimetype) ?? '', voicesBy: voicesBy ?? '', expected: ctx.voiceGeneration },
      });
    }
  }

  const mimetype = str(file.attrs.mimetype) ?? '';

  // Faces found by other models than EMS runs now, on a photo or a video. A file never detected is
  // `missingFaces`'s above, so this asks only one that has `facesAt`.
  if (ctx.faceGeneration === FACE_MODEL && !undecodable && PICTURE_MIMETYPE.test(mimetype) && str(file.attrs.facesAt)) {
    const facesBy = str(file.attrs.facesBy);
    if (facesBy !== ctx.faceGeneration) {
      events.push({
        type: MEDIA_EVENTS.facesStale,
        subject: filePath,
        nodeId: file.id,
        time: now,
        source: MEDIA_EVENT_SOURCE,
        data: { mimetype, facesBy: facesBy ?? '', expected: ctx.faceGeneration },
      });
    }
  }

  // A scan whose damage was never read, or read by another method than EMS's now: the first is a
  // scan that arrived while nothing listened, or one whose camera was marked a digitizer after it
  // was interpreted, which marks it `digitized` without interpreting it again.
  if (!undecodable && interpreted && file.attrs.digitized === true && RESTORABLE.has(mimetype)) {
    const damageBy = str(file.attrs.damageBy);
    if (!str(file.attrs.damageAt) || (ctx.damageGeneration !== undefined && damageBy !== ctx.damageGeneration)) {
      events.push({
        type: MEDIA_EVENTS.damageMissing,
        subject: filePath,
        nodeId: file.id,
        time: now,
        source: MEDIA_EVENT_SOURCE,
        data: { mimetype, damageBy: damageBy ?? '' },
      });
    }
  }

  // A position whose geocode never ran is its own gap: nothing re-emits
  // position.available once the node exists.
  const position = await ctx.getNode(`${filePath}/position`);

  if (position && !position.attrs.geocodedAt) {
    events.push(...await deriveForPosition(`${filePath}/position`, ctx, now));
  }

  if (position && ctx.weather && weatherOwed(file.attrs, position.attrs)) {
    events.push({
      type: MEDIA_EVENTS.weatherOwed,
      subject: `${filePath}/position`,
      nodeId: position.id,
      time: now,
      source: MEDIA_EVENT_SOURCE,
      data: { filePath },
    });
  }

  return events;
}

/** `media.face.detected` for the face region at `regionPath`, a direct child of its file's `regions/`. */
const faceFact = (regionPath: string, region: NodeSnapshot, now: number): Omit<DomainEvent, 'id'> => ({
  type: MEDIA_EVENTS.faceDetected,
  subject: regionPath,
  nodeId: region.id,
  time: now,
  source: MEDIA_EVENT_SOURCE,
  data: {
    filePath: parentOf(parentOf(regionPath)),
    fileId: str(region.attrs.fileId) ?? '',
    confidence: num(region.attrs.confidence) ?? null,
  },
});

/**
 * The faces and voices of a file whose mode changed that wait for it to be no longer hidden before
 * they start a person (`awaitsUnhide`), announced once for the file's faces and once for its
 * voices. One still hidden is left waiting by `assign-faces` and `assign-speakers`.
 */
async function deriveAwaitingUnhide(event: VfsEventInput, file: NodeSnapshot, ctx: RuleContext, now: number): Promise<Omit<DomainEvent, 'id'>[]> {
  if (event.type !== 'updated' || !(event.changedProps ?? []).includes('mode')) return [];
  if (!num(file.attrs.faceCount) && !str(file.attrs.speakersAt)) return [];
  const waiting = ((await ctx.awaitingUnhideIn?.(event.path)) ?? []).filter(({ node }) => !str(node.attrs.personId));
  return [
    ...(waiting.some(({ node }) => node.type === REGION_TYPE)
      ? [{
        type: MEDIA_EVENTS.facesUnhidden,
        subject: event.path,
        nodeId: file.id,
        time: now,
        source: MEDIA_EVENT_SOURCE,
        data: { filePath: event.path, mimetype: str(file.attrs.mimetype) ?? '' },
      }]
      : []),
    ...(waiting.some(({ node }) => node.attrs.embeddingType === VOICE_EMBEDDING_TYPE) ? [speakersFact(event.path, file, now)] : []),
  ];
}

/** Facts derivable from an embedding node: a face's. */
async function deriveForEmbedding(
  path: string,
  ctx: RuleContext,
  now: number,
): Promise<Omit<DomainEvent, 'id'>[]> {
  const node = await ctx.getNode(path);

  if (!node) return [];

  const embeddingType = str(node.attrs.embeddingType) ?? '';
  const parent = parentOf(path);

  // <file>/regions/face-N/embedding — one event per face, about its region, where the person is written.
  if ((embeddingType === FACE_EMBEDDING_TYPE || embeddingType === FACE_PROFILE_EMBEDDING_TYPE) && nameOf(path) === 'embedding' && nameOf(parentOf(parent)) === 'regions') {
    const region = await ctx.getNode(parent);
    if (!region) return [];
    return [faceFact(parent, region, now)];
  }

  return [];
}

/** Facts derivable from a file's position node. */
async function deriveForPosition(
  path: string,
  ctx: RuleContext,
  now: number,
): Promise<Omit<DomainEvent, 'id'>[]> {
  if (nameOf(path) !== 'position') return [];

  const node = await ctx.getNode(path);

  if (!node) return [];

  const filePath = parentOf(path);
  const file = await ctx.getNode(filePath);

  if (!file || file.type !== 'file') return [];

  // No coordinates in `data`: they live in the node's content, which is written
  // just after creation. The geocode step reads them from `$NODE_PATH` anyway,
  // so leaving them out removes a race instead of papering over one.
  return [{
    type: MEDIA_EVENTS.positionAvailable,
    subject: path,
    nodeId: node.id,
    time: now,
    source: MEDIA_EVENT_SOURCE,
    data: { filePath },
  }];
}

/** One album fact. `cause` says which kind of change it stands for, for a reader of `/dev/events`. */
const albumFact = (albumPath: string, album: NodeSnapshot, now: number, cause: string, member?: string): Omit<DomainEvent, 'id'> => ({
  type: MEDIA_EVENTS.albumMembersChanged,
  subject: albumPath,
  nodeId: album.id,
  time: now,
  source: MEDIA_EVENT_SOURCE,
  data: { cause, ...(member ? { member } : {}) },
});

/**
 * The album whose membership a change to the directory at `path` is a change to: the directory
 * itself when it is an album, or its parent when it is an imported album's `files/`. Anything
 * else — a subfolder, a file's `thumbnails/`, a pipeline instance — is nobody's membership.
 *
 * The name test comes before the read, so the bound `directory.child-detached` key costs nothing
 * for the overwhelming majority of directories, which are not called `files`.
 */
async function albumOfContainer(path: string, ctx: RuleContext): Promise<{ path: string; node: NodeSnapshot } | undefined> {
  const node = await ctx.getNode(path);

  if (!node) return undefined;
  if (node.type === 'album') return { path, node };

  if (node.type === 'directory' && nameOf(path) === FILES_DIR_NAME) {
    const parentPath = parentOf(path);
    const parent = await ctx.getNode(parentPath);

    if (parent?.type === 'album') return { path: parentPath, node: parent };
  }

  return undefined;
}

/**
 * The fact a membership change to the container at `path` reveals. The bridge sees these on
 * the container's own `child-attached` / `child-detached`, which carry the parent.
 */
async function deriveForContainer(
  path: string,
  nodeType: string,
  cause: string,
  ctx: RuleContext,
  now: number,
): Promise<Omit<DomainEvent, 'id'>[]> {
  // Free rejection for the churn behind the directory key; an album is always worth the read.
  if (nodeType !== 'album' && !(nodeType === 'directory' && nameOf(path) === FILES_DIR_NAME)) return [];

  const album = await albumOfContainer(path, ctx);

  return album ? [albumFact(album.path, album.node, now, cause)] : [];
}

/**
 * The fact a file arriving at `filePath` reveals about an imported album's `files/` — the one
 * attachment the container's own key cannot report, since `directory.child-attached` is not
 * bound. A file arriving directly in an album is reported by `album.child-attached` and is not
 * repeated here.
 */
async function deriveForFilesDirArrival(
  filePath: string,
  cause: string,
  ctx: RuleContext,
  now: number,
): Promise<Omit<DomainEvent, 'id'>[]> {
  const dir = parentOf(filePath);

  if (nameOf(dir) !== FILES_DIR_NAME) return [];

  const album = await albumOfContainer(dir, ctx);

  return album ? [albumFact(album.path, album.node, now, cause, filePath)] : [];
}

/**
 * One album fact per album holding the file — by its own level or its `files/`, by hard link
 * or by softlink — for a change to what is known about the member rather than to the member
 * set: its capture time arriving or moving, its fingerprint landing. Without `containersOf`
 * (the reconciler) there is nothing to answer.
 */
async function deriveForMemberChange(
  filePath: string,
  file: NodeSnapshot,
  cause: string,
  ctx: RuleContext,
  now: number,
): Promise<Omit<DomainEvent, 'id'>[]> {
  if (!ctx.containersOf || !isIndexableMedia(file)) return [];

  const facts: Omit<DomainEvent, 'id'>[] = [];
  const seen = new Set<string>();

  for (const container of await ctx.containersOf(filePath, file.id)) {
    const album = await albumOfContainer(container, ctx);

    if (!album || seen.has(album.node.id)) continue;
    seen.add(album.node.id);
    facts.push(albumFact(album.path, album.node, now, cause, filePath));
  }

  return facts;
}

/**
 * The fact `exif-interpret` announces by writing `interpretedAt` on the file, which it does last,
 * with the archive's reading of its metadata in `data`; and, since that is where a member's capture
 * time comes from, the album fact of every album holding it. Only on the write that changed it.
 */
async function deriveInterpreted(event: VfsEventInput, file: NodeSnapshot, ctx: RuleContext, now: number): Promise<Omit<DomainEvent, 'id'>[]> {
  if (event.type !== 'updated' || !(event.changedAttrs ?? []).includes(INTERPRETED_AT_ATTR)) return [];
  const fact = await interpretedFact(event.path, file, ctx, now);
  return fact ? [fact, ...await deriveForMemberChange(event.path, file, 'member-indexed', ctx, now)] : [];
}

/** `media.metadata.interpreted` for a file whose metadata the archive has read: when, where, the camera. */
async function interpretedFact(filePath: string, file: NodeSnapshot, ctx: RuleContext, now: number): Promise<Omit<DomainEvent, 'id'> | undefined> {
  const interpretedAt = str(file.attrs[INTERPRETED_AT_ATTR]);
  if (!interpretedAt || !isIndexableMedia(file)) return undefined;
  const exif = await ctx.getNode(`${filePath}/metadata/exif`);
  const where = exif?.attrs.where as { gps?: Record<string, unknown> } | undefined;
  const deviceinfo = exif?.attrs.deviceinfo as { make?: string; model?: string } | undefined;
  const cameraSerial = str(exif?.attrs.deviceSerialNumber) ?? '';
  return {
    type: MEDIA_EVENTS.metadataInterpreted,
    subject: filePath,
    nodeId: file.id,
    time: now,
    source: MEDIA_EVENT_SOURCE,
    data: {
      mimetype: str(file.attrs.mimetype) ?? '',
      interpretedAt,
      takenAt: str(file.attrs.takenAt) ?? null,
      hasGps: Boolean(where?.gps),
      cameraSerial,
      // Whether there is *anything* to match a camera on: a serial, or make and model, since most
      // phones write no serial.
      cameraKey: cameraSerial || str(deviceinfo?.model) || str(deviceinfo?.make) || '',
      // A scan, whose damage is read for restoring.
      digitized: file.attrs.digitized === true,
    },
  };
}

/**
 * Map one VFS mutation to the facts it reveals. Returns an empty array for the
 * overwhelming majority of events — that is the point.
 */
export async function deriveEvents(
  event: VfsEventInput,
  ctx: RuleContext,
  now: number = Date.now(),
): Promise<Omit<DomainEvent, 'id'>[]> {
  if (!isMediaPath(event.path)) return [];

  // Membership events name the container, whatever its type, so they are sorted
  // by event before the node type below gets to say anything.
  if (event.type === 'child-attached' || event.type === 'child-detached') {
    const cause = event.type === 'child-attached' ? 'member-attached' : 'member-detached';
    return await deriveForContainer(event.path, event.nodeType, cause, ctx, now);
  }

  switch (event.nodeType) {
    case 'file': {
      // The child's side of an arrival in an imported album's `files/`. Answered
      // before the node is read: the name test decides for almost every file.
      if (event.type === 'moved') return await deriveForFilesDirArrival(event.path, 'member-attached', ctx, now);

      const arrival = event.type === 'created' ? await deriveForFilesDirArrival(event.path, 'member-attached', ctx, now) : [];
      const file = await ctx.getNode(event.path);
      if (!file) return arrival;
      // A file the media module announces to be read — new, or new bytes — says nothing yet of its
      // old faces or voices: nothing downstream acts on the prior source while it is read again.
      // Only a detection that finished just now is announced, since nothing says so again later.
      if ((await fileFacts(event.path, ctx, now, file)).length > 0) {
        const detected = event.type === 'updated' && (event.changedAttrs ?? []).includes('facesAt');
        return [...arrival, ...(detected ? deriveFacesCompleted(event, file, now) : [])];
      }

      // A capture time that moved under an indexed member — a retime, or a
      // re-resolve — moves the member inside every album holding it. Decided on
      // the names the event carries, so an attr write that left the time alone
      // costs no reverse lookup.
      const retimed = event.type === 'updated' && (event.changedAttrs ?? []).some((name) => CAPTURE_TIME_ATTRS.includes(name))
        ? await deriveForMemberChange(event.path, file, 'member-retimed', ctx, now)
        : [];
      // Stacking reads a member's print, which lands after the attachment and after the metadata:
      // `compute-fingerprint` writes `fingerprintedAt` once every print is there.
      const fingerprinted = event.type === 'updated' && (event.changedAttrs ?? []).includes(FINGERPRINTED_AT_ATTR)
        ? await deriveForMemberChange(event.path, file, 'member-fingerprinted', ctx, now)
        : [];

      // Who reads a member (its mode, owner, group or access list) decides whether what an album
      // works out for everyone, its stacks and span among them, may draw on it: hidden media may not.
      const reshared = event.type === 'updated' && (event.changedProps ?? []).length > 0 ? await deriveForMemberChange(event.path, file, 'member-access', ctx, now) : [];

      return [
        ...arrival,
        ...deriveFacesCompleted(event, file, now),
        ...await deriveInterpreted(event, file, ctx, now),
        ...deriveSpeakersDetected(event, file, now),
        ...retimed,
        ...fingerprinted,
        ...reshared,
        ...await deriveAwaitingUnhide(event, file, ctx, now),
      ];
    }
    case 'album': {
      // Who gets into the album is who reads what it holds, so what its stacks link depends on it.
      if (event.type !== 'updated' || (event.changedProps ?? []).length === 0) return [];
      const album = await ctx.getNode(event.path);
      return album?.type === 'album' ? [albumFact(event.path, album, now, 'album-access')] : [];
    }
    case 'embedding':
      return await deriveForEmbedding(event.path, ctx, now);
    case 'position':
      return await deriveForPosition(event.path, ctx, now);
    case 'media-region':
      return await deriveForRegion(event, ctx, now);
    default:
      return [];
  }
}
