/**
 * Online face → person assignment: the incremental half of face recognition.
 *
 * When a face is detected, its embedding is searched against every other face.
 * A clear match to a face that already belongs to someone reuses that person;
 * otherwise a new unnamed person is minted for it. That is what makes the
 * system self-reinforcing — the second photo of a stranger finds the first,
 * sees it now carries a personId, and joins it instead of creating a rival
 * identity. Naming that person later is one action for the whole run of photos.
 *
 * The batch counterpart is `cluster-faces`, which sees the whole graph at once
 * and is the better tool for a backfill; this path sees one image and must
 * decide immediately. Both share the voting logic in @archive/media/face-cluster, so
 * they cannot drift apart.
 *
 * Faces are regions with an `embedding` child (@archive/media/regions). The search runs
 * over embeddings, each hit is mapped to its region in one batched parent lookup,
 * and the person is read from and written to the region. Votes are keyed by
 * embedding id, since that is what the search returns.
 *
 * **Profiles.** A face turned to a profile (`FACE_PROFILE_EMBEDDING_TYPE`) may join a person as any
 * other, and that is all: no search finds it, so it never votes, and it starts nobody, since
 * nothing could join a person only it is on.
 *
 * **Hidden files.** Recognition runs for everyone, so a face on a file that is hidden, or in a
 * hidden album, decides nothing outside it: it never votes and never starts a person. It may still
 * join a person other files' faces make, since only who sees the file sees that. One that would
 * have started somebody is marked `awaitsUnhide`, and is decided again once the file is no longer
 * hidden (`@archive/media/event-rules`).
 */

import { type Command, NodeAccessDeniedError, NodeNotFoundError, withoutHidden } from '@ein/client';
import { toText } from '@std/streams/to-text';
import { type FaceEdge, propagateLabels } from '@archive/media/face-cluster';
import { type Dims, displayDims, toPixels } from '@media/orientation';
import { MIN_TELLING_SIZE } from '@archive/media/face-quality';
import { withAssignLock } from '@archive/people/assign-lock';
import { createUnnamedPerson, isPersonLeft, isUnnamed, type PersonNodeAttrs, releasePerson } from '@archive/people/person';
import { type BornAttrs, type TakenAttrs, takenBeforeBirth } from '@archive/people/before-birth';
import { FAINT_LEAD, lowestVoteThreshold, takenYears, voteInTime } from '@archive/media/face-time';
import {
  FACE_EMBEDDING_TYPE,
  FACE_PROFILE_EMBEDDING_TYPE,
  faceEmbeddingPathOf,
  faceEmbeddingsOfRegions,
  MACHINE_SOURCES,
  type RegionAttrs,
  regionsOfEmbeddings,
  regionsPathOf,
} from '@archive/media/regions';

type Vfs = Command['sys']['vfs'];
type Access = Command['access'];

type FaceAttrs = RegionAttrs;

export type AssignOptions = {
  /** Min cosine similarity for a neighbour's vote to count; a face near in time may be a little less alike (@archive/media/face-time). */
  voteThreshold: number;
  /** Min summed similarity of the winner's voters to attach to an existing person. */
  attachThreshold: number;
  /** Winner must beat the runner-up by this factor. */
  margin: number;
  /** Min share of the whole weighted vote the winner must hold. */
  minShare: number;
  /** What the vote of a face recognition tagged itself counts for, against 1 for a person's decision. */
  autoVoteWeight: number;
  /** Shortest side of a face, in display-frame pixels, below which it joins nobody. */
  minAttachSize: number;
  /** How many of the nearest faces that belong to someone vote. */
  k: number;
  /** Mint an unnamed person when nothing matches. */
  create: boolean;
  /** A face below these never *seeds* a person; it may still attach to one. */
  minCreateConfidence: number;
  /** Shortest side of the face, in display-frame pixels. */
  minCreateSize: number;
  /**
   * Re-decide faces a previous automatic run assigned. One that no longer wins anybody loses its
   * person and stays unidentified, unless it started that person itself; nothing starts a new one.
   */
  reassign: boolean;
  /**
   * Join people with a name only, and decide again too the faces recognition put on an unnamed
   * person: one that wins somebody named moves to them, every other face stays as it is.
   */
  namedOnly: boolean;
  /** Allow one person on two faces of the same image (collages, mirrors). */
  allowDuplicatePerson: boolean;
  dryRun: boolean;
};

/**
 * The thresholds are on the recogniser's scale (`FACE_MODEL`): for TransFace they let through the
 * same share of different-person pairs as 0.5 and 0.55 did for the recogniser before it, measured
 * on an archive's named faces (ein/core#887).
 *
 * The share, the weight of recognition's own tags and the size to join someone were measured on an
 * archive of 264,000 faces, 46,000 of them tagged by people, each decided again without itself
 * (EIN-2108): the margin and summed similarity alone put 1.9 % of the people-tagged faces they
 * recognised on the wrong person, and gave the most-pictured person thousands of hands, backs of
 * heads and strangers; with these 0.5 %, recognising 90 % of the faces instead of 95 %.
 *
 * Starting a person takes a surer face than joining one. What the detector is less than 0.95 sure
 * of is mostly blurred bystanders, hands and round red objects, which look alike to the recogniser
 * and gather into one unnamed person. Hardly any named person is without a face that sure, while
 * many unnamed ones are (EIN-2436).
 */
export const DEFAULT_ASSIGN_OPTIONS: AssignOptions = {
  voteThreshold: 0.51,
  attachThreshold: 0.56,
  margin: 1.2,
  minShare: 0.7,
  autoVoteWeight: 0.25,
  minAttachSize: MIN_TELLING_SIZE,
  k: 24,
  create: true,
  minCreateConfidence: 0.95,
  minCreateSize: 48,
  reassign: false,
  namedOnly: false,
  allowDuplicatePerson: false,
  dryRun: false,
};

/** The options with the archive's face settings (`CFG_FACE_*`) in place of the defaults; one that is not a number is left out. */
export const assignOptionsOf = (env: Record<string, string | undefined>): AssignOptions => {
  const read = (key: string, fallback: number): number => {
    const raw = env[key]?.trim();
    return raw && Number.isFinite(Number(raw)) ? Number(raw) : fallback;
  };
  const base = DEFAULT_ASSIGN_OPTIONS;
  return {
    ...base,
    voteThreshold: read('CFG_FACE_VOTE_THRESHOLD', base.voteThreshold),
    attachThreshold: read('CFG_FACE_ATTACH_THRESHOLD', base.attachThreshold),
    margin: read('CFG_FACE_MARGIN', base.margin),
    k: read('CFG_FACE_K', base.k),
    minCreateConfidence: read('CFG_FACE_MIN_CREATE_CONFIDENCE', base.minCreateConfidence),
    minCreateSize: read('CFG_FACE_MIN_CREATE_SIZE', base.minCreateSize),
  };
};

/**
 * How many of the nearest faces are read for a vote: the first width, and the wider one when the
 * first does not settle it. Many of them belong to nobody, since recognition leaves the faces it
 * cannot tell without a person, so both are wider than `k`; most of a search's cost grows with it.
 */
const SEARCH_WIDTHS = [64, 400];

type AssignReason =
  | 'attached'
  | 'created'
  | 'unassigned'
  | 'skipped-locked'
  | 'skipped-no-vector'
  | 'skipped-assigned'
  | 'skipped-gate'
  | 'skipped-hidden'
  | 'skipped-no-match';

type AssignResult = {
  /** The region. */
  facePath: string;
  /** The region's node id. */
  faceId: string;
  personId: string | null;
  created: boolean;
  confidence: number;
  reason: AssignReason;
};

const occ = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v !== 'null';

const nowIso = () => new Date().toISOString().replace(/\.\d+Z$/, 'Z');

/**
 * The stored vector, as the `[0.1,0.2,…]` JSON text findSimilar expects back.
 * Null when the embedding has none yet.
 */
const readVector = async (vfs: Vfs, access: Access, path: string): Promise<Uint8Array | null> => {
  const handle = await vfs.open(access, path, { mode: 'r' });
  try {
    const text = await toText(handle.readable);
    return text.length > 0 ? new TextEncoder().encode(text) : null;
  } finally {
    await handle.close();
  }
};

/**
 * The person a face's vector votes for: its `k` nearest stored faces that belong to someone, each
 * a vote as strong as their likeness and as near in time to `taken` as their photo
 * (@archive/media/face-time), decided by the same rules as every assignment (`propagateLabels`). A face that belongs to nobody takes none of the `k` places. `faceId` is the face's own embedding, never its own neighbour; `counts` says
 * which neighbours may vote, `barred` who may not win though their votes count against whoever
 * does, and nobody born after `taken` gets a vote: a look-alike older
 * sibling's faces would otherwise put a child on photos from before the child was born
 * (ein/core#1587). A person with a name wins only when a face a person decided is theirs lies
 * within the vote threshold, among the voters or behind them; when that is only a faint likeness,
 * allowed for being near in time, it must also be clearly nearer than anybody else's. A face on a hidden file has no vote, whatever `access` sees. Undefined when no person
 * wins clearly enough.
 */
const voteForPerson = async (
  vfs: Vfs,
  access: Access,
  vector: Uint8Array,
  faceId: string,
  opts: Pick<AssignOptions, 'k' | 'voteThreshold' | 'margin' | 'attachThreshold' | 'minShare' | 'autoVoteWeight' | 'namedOnly'>,
  counts: (neighbour: FaceAttrs & { personId: string }) => boolean,
  rejected?: string[],
  taken: TakenAttrs = {},
  barred: ReadonlySet<string> = new Set(),
): Promise<{ personId: string; confidence: number } | undefined> => {
  const takenAt = takenYears(taken);
  const floor = takenAt === undefined ? opts.voteThreshold : lowestVoteThreshold(opts.voteThreshold);
  for (const width of SEARCH_WIDTHS) {
    const last = width === SEARCH_WIDTHS.at(-1);
    const found = await vfs.findSimilar(withoutHidden(access), FACE_EMBEDDING_TYPE, vector, Math.max(opts.k, width), floor);
    const matches = found.filter((m) => m.id !== faceId);
    const regionOf = await regionsOfEmbeddings(vfs, access, matches.map((m) => m.id));
    const regionIds = [...new Set(regionOf.values())];
    const neighbours = regionIds.length > 0 ? await vfs.getNodesByIds<FaceAttrs>(access, regionIds) : new Map();
    const voters = matches.flatMap((m) => {
      const attrs = neighbours.get(regionOf.get(m.id) ?? '')?.attrs;
      const personId = attrs?.personId;
      return attrs && occ(personId) && counts({ ...attrs, personId }) ? [{ id: m.id, similarity: m.similarity, attrs, personId }] : [];
    });
    const people = await vfs.getNodesByIds<PersonNodeAttrs & BornAttrs>(access, [...new Set(voters.map((v) => v.personId))]);
    const files = takenAt === undefined ? new Map() : await vfs.getNodesByIds<TakenAttrs>(access, [...new Set(voters.map((v) => v.attrs.fileId).filter(occ))]);
    const labeled = new Map<string, string>();
    const voterWeight = new Map<string, number>();
    const vouched = new Set<string>();
    // Each person's nearest face that a person decided, those too faint to vote among them.
    const nearest = new Map<string, number>();
    const edges: FaceEdge[] = [];
    for (const { id, similarity, attrs, personId } of voters) {
      const byMachine = MACHINE_SOURCES.has(attrs.personSource ?? '');
      if (!byMachine) nearest.set(personId, Math.max(similarity, nearest.get(personId) ?? 0));
      const inTime = voteInTime(opts.voteThreshold, takenAt, takenYears(files.get(attrs.fileId ?? '')?.attrs ?? {}), people.get(personId)?.attrs);
      if (similarity < inTime.threshold) continue;
      if (!byMachine) vouched.add(personId);
      if (labeled.size >= opts.k) continue;
      labeled.set(id, personId);
      voterWeight.set(id, inTime.weight * (byMachine ? opts.autoVoteWeight : 1));
      edges.push({ a: id, b: faceId, sim: similarity });
    }
    // A short answer is no sign that there are no more: the index is approximate, and what `access`
    // does not see is left out of it. The wider search also walks more of the index.
    if (!last && labeled.size < opts.k) continue;

    const unborn = [...new Set(labeled.values())].filter((id) => takenBeforeBirth(taken, people.get(id)?.attrs ?? {}));
    const refused = new Set([...(rejected ?? []), ...unborn]);
    const { assignments } = propagateLabels(edges, labeled, {
      threshold: floor,
      minMargin: opts.margin,
      minVotes: opts.attachThreshold,
      minShare: opts.minShare,
      voterWeight,
      rejected: refused.size > 0 ? new Map([[faceId, refused]]) : undefined,
      barred: barred.size > 0 ? new Map([[faceId, barred]]) : undefined,
    });
    const winner = assignments.find((a) => a.faceId === faceId);
    // Faces left with somebody who is gone give nobody to join.
    if (!winner || !(await isPersonLeft(vfs, winner.personId))) return undefined;
    // Someone with a name has faces a person decided, and a face that is theirs lies near one of
    // them: one only near faces recognition gave them, dark or blurred ones alike, is not (EIN-2108).
    if (opts.namedOnly || !vouched.has(winner.personId)) {
      const person = people.get(winner.personId);
      if (isUnnamed(person?.attrs)) {
        if (opts.namedOnly) return undefined;
      } else if (person && !vouched.has(winner.personId)) {
        if (last) return undefined;
        continue;
      }
    }
    const own = nearest.get(winner.personId);
    if (own !== undefined && own < opts.voteThreshold) {
      const rival = Math.max(0, ...[...nearest].filter(([id]) => id !== winner.personId && !refused.has(id)).map(([, similarity]) => similarity));
      if (own < rival + FAINT_LEAD) return undefined;
    }
    return { personId: winner.personId, confidence: winner.confidence };
  }
};

/**
 * The person a face seen elsewhere than in a stored file is, such as a camera's live picture: its
 * vector (TransFace's, unit length) voted on by the stored faces as those of a photo taken now
 * would be, by the face settings in `env`. Undefined when nobody wins.
 */
export const matchFace = async (
  vfs: Vfs,
  access: Access,
  vector: number[],
  env: Record<string, string | undefined>,
): Promise<{ personId: string; confidence: number } | undefined> =>
  await voteForPerson(vfs, access, new TextEncoder().encode(JSON.stringify(vector)), 'live', assignOptionsOf(env), () => true, undefined, { takenAt: nowIso() });

/**
 * Whether a face being decided is no longer the one read: a redo of the file's faces
 * (`detect-faces -f`) removed its region, kept the region as a tag, or gave it a new embedding.
 * The redo announces the file again once it is done (`media.faces.completed`), so a face
 * that went is skipped as one that was never there (ein/core#987).
 */
const vanished = async (vfs: Vfs, access: Access, facePath: string, embeddingId: string, error: unknown): Promise<boolean> =>
  error instanceof NodeNotFoundError &&
  await vfs.get(access, faceEmbeddingPathOf(facePath)).then((embedding) => embedding.id !== embeddingId, () => true);

/** Whether only seeing hidden things reads the file: it is hidden itself, or lies in a hidden folder. One that is gone is not. */
export const isHiddenFile = async (vfs: Vfs, access: Access, filePath: string): Promise<boolean> => {
  try {
    await vfs.get(withoutHidden(access), filePath);
    return false;
  } catch (error) {
    if (error instanceof NodeAccessDeniedError) return true;
    if (error instanceof NodeNotFoundError) return false;
    throw error;
  }
};

/**
 * Whether two of a video's faces are on screen at once. Only then are they surely two people:
 * one person seen at two moments the detector could not join is two faces of the same video.
 */
const together = (a: RegionAttrs['appearances'], b: RegionAttrs['appearances']): boolean =>
  Array.isArray(a) && Array.isArray(b) && a.some(([start, end]) => b.some(([otherStart, otherEnd]) => start < otherEnd && otherStart < end));

/** Which of the people `personIds` names have no name. */
const unnamedAmong = async (vfs: Vfs, access: Access, personIds: string[]): Promise<Set<string>> => {
  const people = await vfs.getNodesByIds<PersonNodeAttrs>(access, [...new Set(personIds)]);
  return new Set([...people].filter(([, person]) => isUnnamed(person.attrs)).map(([id]) => id));
};

/** The shortest side of a face in display-frame pixels; undefined when the frame or box is unknown. */
const sideOf = (attrs: FaceAttrs, dims?: Dims): number | undefined => {
  if (!attrs.faceBox || !dims) return undefined;
  const pixels = toPixels(attrs.faceBox, dims);
  return Math.min(pixels.width, pixels.height);
};

/**
 * Big and confident enough to be worth treating as a new identity.
 *
 * `faceBox` is a fraction of the display frame, so the size gate needs that frame's dimensions
 * to stay a pixel threshold ("enough detail to identify"). Unknown dimensions mean no gate:
 * refusing to seed would be worse than seeding a small face.
 */
const canSeedPerson = (attrs: FaceAttrs, opts: AssignOptions, dims?: Dims): boolean => {
  if ((attrs.confidence ?? 0) < opts.minCreateConfidence) return false;
  return (sideOf(attrs, dims) ?? Infinity) >= opts.minCreateSize;
};

/** Whether the face at `facePath` is a profile, whose vector no search finds. */
const isProfile = async (vfs: Vfs, access: Access, facePath: string): Promise<boolean> =>
  (await vfs.get<{ embeddingType?: string }>(access, faceEmbeddingPathOf(facePath))).attrs.embeddingType === FACE_PROFILE_EMBEDDING_TYPE;

/**
 * Decide a person for every unassigned face of one image.
 *
 * Faces are handled best-first so the clearest one seeds a new person, and the
 * weaker ones then have something to attach to.
 */
export const assignFacesForFile = async (
  vfs: Vfs,
  access: Access,
  filePath: string,
  options: Partial<AssignOptions> = {},
): Promise<AssignResult[]> => {
  const opts = { ...DEFAULT_ASSIGN_OPTIONS, ...options };

  const regionsPath = regionsPathOf(filePath);
  let children;
  try {
    children = await vfs.children<FaceAttrs>(access, regionsPath);
  } catch {
    return []; // no regions directory
  }
  // A region without an embedding is a tag: a box and maybe a name, nothing to search with.
  const embeddingOf = await faceEmbeddingsOfRegions(vfs, access, children.map((c) => c.node.id));

  // The size gate is in pixels, the boxes are fractions: one read of the image gives the frame
  // they are fractions of, and when it was taken, which rules out everyone born after.
  let dims: Dims | undefined;
  let taken: TakenAttrs = {};
  try {
    const file = await vfs.get<{ width?: number; height?: number; angle?: unknown } & TakenAttrs>(access, filePath);
    const { width, height } = file.attrs;
    if (typeof width === 'number' && typeof height === 'number') dims = displayDims(width, height, file.attrs.angle);
    taken = { takenAt: file.attrs.takenAt, takenAtQualifier: file.attrs.takenAtQualifier };
  } catch {
    // no dimensions — the gate below is skipped rather than guessed
  }

  const hidden = await isHiddenFile(vfs, access, filePath);

  // Persons already on this file: a person cannot be two faces in one photo, nor two faces on
  // screen together in a video. Kept current as this run assigns.
  const personOf = new Map(children.map((c) => [c.node.id, c.node.attrs.personId]));
  const takenFor = (region: (typeof children)[number]): Set<string> => {
    const mine = region.node.attrs.appearances;
    const taken = new Set<string>();
    for (const other of children) {
      if (other.node.id === region.node.id) continue;
      const personId = personOf.get(other.node.id);
      if (!occ(personId)) continue;
      if (Array.isArray(mine) && !together(mine, other.node.attrs.appearances)) continue;
      taken.add(personId);
    }
    return taken;
  };

  const onUnnamed = opts.namedOnly ? await unnamedAmong(vfs, access, [...personOf.values()].filter(occ)) : new Set<string>();

  const candidates = children
    .filter((c) => {
      const a = c.node.attrs;
      if (!embeddingOf.has(c.node.id)) return false;
      if (occ(a.personId)) return a.personSource === 'auto' && (opts.namedOnly ? onUnnamed.has(a.personId) : opts.reassign);
      return true;
    })
    .sort((x, y) => (y.node.attrs.confidence ?? 0) - (x.node.attrs.confidence ?? 0));

  const results: AssignResult[] = [];

  for (const child of candidates) {
    const facePath = `${regionsPath}/${child.name}`;
    const faceId = child.node.id;
    const embeddingId = embeddingOf.get(faceId)!;
    const attrs = child.node.attrs;

    if (attrs.assignLocked === true) {
      results.push({ facePath, faceId, personId: null, created: false, confidence: 0, reason: 'skipped-locked' });
      continue;
    }

    const decide = async (): Promise<AssignResult> => {
      const takenPersonIds = takenFor(child);
      const settled = attrs.awaitsUnhide === true ? { awaitsUnhide: null } : {};
      const vector = await readVector(vfs, access, faceEmbeddingPathOf(facePath));
      if (!vector) {
        return { facePath, faceId, personId: null, created: false, confidence: 0, reason: 'skipped-no-vector' };
      }

      // Only neighbours that already belong to someone can vote, and only from other files: a
      // video's other faces are no evidence. Two faces in one photo are different people, so
      // whoever is on another face of it may not win this one, though their votes still count.
      // A face too small to tell anyone by joins nobody: its likeness to everyone is noise.
      const side = sideOf(attrs, dims);
      const winner = side !== undefined && side < opts.minAttachSize ? undefined : await voteForPerson(
        vfs,
        access,
        vector,
        embeddingId,
        opts,
        (neighbour) => !(neighbour.fileId && neighbour.fileId === attrs.fileId),
        Array.isArray(attrs.rejectedPersonIds) ? attrs.rejectedPersonIds : undefined,
        taken,
        opts.allowDuplicatePerson ? undefined : takenPersonIds,
      );

      // The person a face decided again had: left behind when it goes to somebody else or nobody.
      const had = occ(attrs.personId) ? attrs.personId : undefined;
      const leave = async () => {
        if (had && !opts.dryRun) await releasePerson(vfs, access, had, new Set([faceId]));
      };

      if (winner) {
        if (!opts.dryRun) {
          await vfs.update(access, facePath, {
            attrs: {
              personId: winner.personId,
              personSource: 'auto',
              personConfidence: winner.confidence,
              personAssignedAt: nowIso(),
              ...settled,
            },
          });
        }
        if (winner.personId !== had) await leave();
        personOf.set(faceId, winner.personId);
        return { facePath, faceId, personId: winner.personId, created: false, confidence: winner.confidence, reason: 'attached' };
      }

      if (opts.namedOnly) {
        return { facePath, faceId, personId: had ?? null, created: false, confidence: 0, reason: 'skipped-no-match' };
      }

      if (had) {
        // A face that started its person (no confidence: nobody voted for it) stays theirs; one
        // that only joined someone and no longer wins them stays unidentified, never seeds anew.
        if (attrs.personConfidence === null || attrs.personConfidence === undefined) {
          return { facePath, faceId, personId: had, created: false, confidence: 0, reason: 'skipped-assigned' };
        }
        if (!opts.dryRun) {
          await vfs.update(access, facePath, { attrs: { personId: null, personSource: null, personConfidence: null, personAssignedAt: null } });
          await leave();
        }
        personOf.set(faceId, undefined);
        return { facePath, faceId, personId: null, created: false, confidence: 0, reason: 'unassigned' };
      }

      // Starting someone is for a face just detected: a re-decision leaves an unmatched face as it
      // is, or every face an earlier pass took off somebody would become a person of its own.
      if (!opts.create || opts.reassign) {
        return { facePath, faceId, personId: null, created: false, confidence: 0, reason: 'skipped-no-match' };
      }
      if (!canSeedPerson(attrs, opts, dims) || await isProfile(vfs, access, facePath)) {
        // A tiny or uncertain detection — a background face in a crowd shot — or a profile
        // may join someone later, but must not mint an identity of its own.
        return { facePath, faceId, personId: null, created: false, confidence: 0, reason: 'skipped-gate' };
      }

      if (hidden) {
        if (!opts.dryRun && attrs.awaitsUnhide !== true) await vfs.update(access, facePath, { attrs: { awaitsUnhide: true } });
        return { facePath, faceId, personId: null, created: false, confidence: 0, reason: 'skipped-hidden' };
      }

      if (opts.dryRun) {
        return { facePath, faceId, personId: null, created: true, confidence: 0, reason: 'created' };
      }

      const person = await createUnnamedPerson(vfs, access, { createdBy: 'assign-faces', representativeFaceId: faceId });
      try {
        await vfs.update(access, facePath, {
          attrs: {
            personId: person.id,
            personSource: 'auto',
            personConfidence: null,
            personAssignedAt: nowIso(),
            ...settled,
          },
        });
      } catch (error) {
        // The face went before it was given the person: the person minted for it holds nothing.
        await releasePerson(vfs, access, person.id, new Set([faceId]));
        throw error;
      }
      personOf.set(faceId, person.id);
      return { facePath, faceId, personId: person.id, created: true, confidence: 0, reason: 'created' };
    };

    try {
      results.push(await withAssignLock(decide));
    } catch (error) {
      if (await vanished(vfs, access, facePath, embeddingId, error)) continue;
      throw error;
    }
  }

  return results;
};
