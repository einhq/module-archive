/**
 * Camera RAWs and the pictures made from them: which RAW and which picture are one shot, and filing the RAW
 * under the picture as a version (`@archive/media/versions`). A RAW is the negative of its picture, neither a
 * better nor a lesser version of it, so the two are never look-alikes (`@archive/media/near-duplicates`).
 *
 * A RAW goes under a picture shown to be of its shot (`isShot`): one of the same base name, in its folder or
 * with its capture time, or under any name one of the same capture (`sameCapture`): taken in the same second at
 * the same fraction of it, by the same camera as far as both say. The second alone shows nothing, as a burst
 * has several frames in one.
 *
 * It never leaves the library, or an inbox, for somebody's staging area (`mayGoUnder`): a staged RAW goes
 * under a picture staged in the same inbox, or one in the library its owner can see, and one in the library
 * waits until the picture is there too.
 */
import { basename, dirname, extname, join } from '@std/path';
import type { Command, NodeChildEntry } from '@ein/client';
import { accessOfUser, COVER_LINK_NAME, isRawExtension, isRawMimetype, setCover, withoutHidden } from '@ein/client';
import type { MediaHashes, RawPartner, RawSortOutcome } from '@archive/media/api';
import { sameCapture } from '@archive/media/near-duplicates';
import { dropRegions, VERSIONS_DIR } from '@archive/media/versions';
import { isLibraryPath } from '@archive/paths';
import { type ExifFacts, exifFactsOf } from '@archive/staging/near-candidates';
import { stagedPlace } from '@archive/staging/paths';

/** What pairing reads of a file's attrs. */
type FileAttrsView = { mimetype?: string; takenAt?: string; cameraPath?: string; sourceId?: string; width?: number; height?: number } & MediaHashes;

/** A file as pairing knows it. */
export type FileMeta = { id: string; path: string; name: string } & FileAttrsView;

type Candidate = RawPartner & { meta: FileMeta };

/** Files one read of the store returns at most. */
export const SCAN_LIMIT = 1_000_000;

/** Files whose metadata is read at once. */
const FACTS_CHUNK = 1_000;

/** Basename without extension, lowercased — the pairing key for filename matching. */
function stem(name: string): string {
  const base = basename(name);
  const ext = extname(base);
  return base.slice(0, base.length - ext.length).toLowerCase();
}

/** Whether a file is a camera RAW, by its mimetype or its name. */
export function isRaw(meta: Pick<FileMeta, 'mimetype' | 'name'>): boolean {
  return isRawMimetype(meta.mimetype) || isRawExtension(meta.name);
}

/** Whether a file can be the picture a RAW belongs to: an image, and no RAW. */
const isPicture = (meta: FileMeta): boolean => meta.mimetype?.startsWith('image/') === true && !isRaw(meta);

/** The file at `path`, whose node is `id`, as pairing knows it. */
export function metaFrom(id: string, path: string, attrs: FileAttrsView): FileMeta {
  return {
    id,
    path,
    name: basename(path),
    mimetype: attrs.mimetype,
    takenAt: attrs.takenAt,
    cameraPath: attrs.cameraPath,
    sourceId: attrs.sourceId,
    width: attrs.width,
    height: attrs.height,
    sha256: attrs.sha256,
    sha1: attrs.sha1,
    md5: attrs.md5,
  };
}

/** Whether two files hold the same bytes, by the strongest hash both carry; never when they share none. */
function sameBytes(a: MediaHashes, b: MediaHashes): boolean {
  for (const hash of ['sha256', 'sha1', 'md5'] as const) {
    if (a[hash] && b[hash]) return a[hash] === b[hash];
  }
  return false;
}

/** A partner as a report names it. */
export const partnerOf = ({ path, score, reasons }: Candidate): RawPartner => ({ path, score, reasons });

/** Whether a partner is shown to be of the same shot, by its name or its capture, so a RAW may go under it. */
export const isShot = ({ reasons }: Pick<RawPartner, 'reasons'>): boolean => reasons.includes('stem') || reasons.includes('capture');

/** Whether `raw` may go under `picture`, by where the two are: never into a staging area it is not in, nor out of one but to the library. */
const mayGoUnder = (raw: FileMeta, picture: FileMeta): boolean => {
  const [from, to] = [stagedPlace(raw.path)?.user, stagedPlace(picture.path)?.user];
  return to === undefined ? from === undefined || isLibraryPath(picture.path) : from === to;
};

/** What pairing reads besides the files paired: the originals of each capture time, what their metadata says, and each folder's files. */
type PartnerSource = {
  sameTime(takenAt: string): FileMeta[];
  facts(id: string): ExifFacts | undefined;
  folder(dir: string): Promise<FileMeta[]>;
};

/**
 * The partner source for `targets`: the originals sharing a capture time with any of them, read in
 * one query, with the metadata of those that have a RAW and a picture among them; and each folder
 * listed the first time a target in it asks, or without `folders` none.
 */
export async function partnerSource(cmd: Command, targets: FileMeta[], { folders: listed = true }: { folders?: boolean } = {}): Promise<PartnerSource> {
  const times = [...new Set(targets.flatMap((t) => t.takenAt ? [t.takenAt] : []))];
  const byTime = new Map<string, FileMeta[]>();
  if (times.length > 0) {
    const rows = await cmd.sys.vfs.query(cmd.access, {
      types: ['file'],
      where: [
        { ref: 'takenAt', op: 'in', value: times },
        { ref: 'sourceId', op: 'missing' },
      ],
      limit: SCAN_LIMIT,
    });
    for (const row of rows) {
      const meta = metaFrom(row.id, row.absPath, row.node.attrs as FileAttrsView);
      byTime.set(meta.takenAt!, [...byTime.get(meta.takenAt!) ?? [], meta]);
    }
  }

  const mixed = [...byTime.values()].filter((metas) => metas.some(isRaw) && metas.some(isPicture)).flat().map((meta) => meta.id);
  const facts = new Map<string, ExifFacts>();
  for (let start = 0; start < mixed.length; start += FACTS_CHUNK) {
    for (const [id, each] of await exifFactsOf(cmd.sys.vfs, cmd.access, mixed.slice(start, start + FACTS_CHUNK))) facts.set(id, each);
  }

  const folders = new Map<string, Promise<FileMeta[]>>();
  const list = async (dir: string): Promise<FileMeta[]> => {
    let entries: NodeChildEntry[];
    try {
      entries = await cmd.sys.vfs.children(cmd.access, dir);
    } catch {
      return [];
    }
    return entries
      .filter((entry) => entry.node.type === 'file')
      .map((entry) => metaFrom(entry.node.id, join(dir, entry.name), entry.node.attrs as FileAttrsView));
  };

  return {
    sameTime: (takenAt) => byTime.get(takenAt) ?? [],
    facts: (id) => facts.get(id),
    folder: (dir) => {
      if (!listed) return Promise.resolve([]);
      if (!folders.has(dir)) folders.set(dir, list(dir));
      return folders.get(dir)!;
    },
  };
}

/**
 * Every picture likely related to the RAW `target`, or RAW to a picture, best first. Of those as likely, the
 * largest first when each is of its very capture, as a small copy of the picture is too.
 */
export async function findPartners(source: PartnerSource, target: FileMeta): Promise<Candidate[]> {
  const targetIsRaw = isRaw(target);
  const dir = dirname(target.path);
  const targetStem = stem(target.name);

  const candidates = new Map<string, FileMeta>();

  // Metadata candidates: originals sharing the capture timestamp.
  if (target.takenAt) {
    for (const meta of source.sameTime(target.takenAt)) {
      if (meta.path !== target.path) candidates.set(meta.path, meta);
    }
  }

  // Filename candidates: siblings in the same directory with the same stem.
  for (const meta of await source.folder(dir)) {
    if (stem(meta.name) !== targetStem) continue;
    if (meta.path === target.path || candidates.has(meta.path)) continue;
    candidates.set(meta.path, meta);
  }

  const partners: Candidate[] = [];
  for (const c of candidates.values()) {
    if (c.sourceId) continue; // never pair with a rendition/version
    if (targetIsRaw ? !isPicture(c) : !isRaw(c)) continue;
    if (!(targetIsRaw ? mayGoUnder(target, c) : mayGoUnder(c, target))) continue;

    let score = 0;
    const reasons: RawPartner['reasons'] = [];
    if (stem(c.name) === targetStem) {
      score += 100;
      reasons.push('stem');
    }
    const [own, theirs] = [source.facts(target.id), source.facts(c.id)];
    if (c.takenAt && c.takenAt === target.takenAt && own && theirs && sameCapture(own, theirs)) {
      score += 100;
      reasons.push('capture');
    }
    if (dirname(c.path) === dir) {
      score += 50;
      reasons.push('dir');
    }
    if (c.takenAt && target.takenAt && c.takenAt === target.takenAt) {
      score += 40;
      reasons.push('time');
    }
    if (c.cameraPath && target.cameraPath && c.cameraPath === target.cameraPath) {
      score += 20;
      reasons.push('camera');
    }
    partners.push({ path: c.path, score, reasons, meta: c });
  }

  partners.sort((a, b) => b.score - a.score || (areOneCapture(a, b) ? pixelsOf(b) - pixelsOf(a) : 0) || a.path.localeCompare(b.path));
  return partners;
}

const pixelsOf = ({ meta }: Candidate): number => (meta.width ?? 0) * (meta.height ?? 0);
const areOneCapture = (a: Candidate, b: Candidate): boolean => a.reasons.includes('capture') && b.reasons.includes('capture');

/** Whether nothing says which of two partners a RAW belongs to. */
const isTie = (a: Candidate, b: Candidate): boolean => a.score === b.score && !(areOneCapture(a, b) && pixelsOf(a) !== pixelsOf(b));

/**
 * Those of `partners` that `raw` may go under as far as who sees them: a staged RAW goes under a library picture only when
 * the owner of its staging area sees that, or it would be lost to them.
 */
const seenByOwner = async (cmd: Command, raw: FileMeta, partners: Candidate[]): Promise<Candidate[]> => {
  const user = stagedPlace(raw.path)?.user;
  if (user === undefined || !partners.some((partner) => isLibraryPath(partner.path))) return partners;
  const access = await accessOfUser(cmd.sys.vfs, cmd.access, user).then(withoutHidden, () => undefined);
  const seen = await Promise.all(
    partners.map(({ path }) => !isLibraryPath(path) || (access !== undefined && cmd.sys.vfs.get(access, path).then(() => true, () => false))),
  );
  return partners.filter((_, i) => seen[i]);
};

/**
 * Move a RAW under its best partner's `versions/` dir as a frozen version and drop its regions.
 * Only a partner shown to be of the same shot (`isShot`) counts: one matched by time and folder alone
 * is reported, never sorted under. Leaves the RAW untouched when there is no such partner, or when
 * the top two tie (ambiguous).
 */
export async function sortRaw(cmd: Command, source: PartnerSource, target: FileMeta): Promise<RawSortOutcome> {
  const partners = await seenByOwner(cmd, target, (await findPartners(source, target)).filter(isShot));
  if (partners.length === 0) return { action: 'left' };
  if (partners.length >= 2 && isTie(partners[0], partners[1])) {
    return { action: 'ambiguous', partner: partners[0].path };
  }

  const best = partners[0];
  let partnerNode;
  try {
    partnerNode = await cmd.sys.vfs.get(cmd.access, best.path);
  } catch {
    return { action: 'error', partner: best.path, error: `partner not found: ${best.path}` };
  }

  const name = basename(target.path);
  const versionsDir = `${best.path}/${VERSIONS_DIR}`;
  const dest = `${versionsDir}/${name}`;
  // A version already there with the same bytes is this RAW filed before, and the RAW a copy of
  // it: the version goes, children and all (an imported file carries its camera, place and people
  // links), and the copy takes its path, so softlinks to either path find the copy.
  let replace = false;
  if (await cmd.sys.vfs.exists(cmd.access, dest)) {
    const existing = await cmd.sys.vfs.get(cmd.access, dest, { follow: false });
    if (!sameBytes(target, existing.attrs as MediaHashes)) {
      return { action: 'error', partner: best.path, error: `already exists: ${dest}` };
    }
    replace = true;
  }

  try {
    // Match the importer layout: versions/ dir, then the RAW moved in and marked
    // frozen + sourceId. frozen keeps it on the durable disk tier despite sourceId,
    // and both attrs are set in one update so it is never transiently 'volatile'.
    await cmd.sys.vfs.ensure(cmd.access, 'directory', best.path, VERSIONS_DIR, { props: { mode: 0o770 } });
    if (replace) {
      await dropRegions(cmd.sys.vfs, cmd.access, dest);
      await cmd.sys.vfs.unlink(cmd.access, dest, versionsDir, { recursive: true });
    }
    const [moved] = await cmd.sys.vfs.renameMany(cmd.access, [{ from: target.path, to: dest }], { failIfExists: true, relink: true });
    if (moved.status === 'rejected') throw moved.reason;
    await cmd.sys.vfs.update(cmd.access, dest, { attrs: { sourceId: partnerNode.id, frozen: true } });
    // A cover that showed the RAW shows its partner, since the version is left out of every listing.
    for (const link of await cmd.sys.vfs.findLinks(cmd.access, dest)) {
      if (basename(link.absPath) === COVER_LINK_NAME) await setCover(cmd.sys.vfs, cmd.access, dirname(link.absPath), best.path, { attrs: link.node.attrs });
    }
    const regions = await dropRegions(cmd.sys.vfs, cmd.access, dest);
    return { action: 'sorted', partner: best.path, dest, regions };
  } catch (e) {
    return { action: 'error', partner: best.path, error: e instanceof Error ? e.message : String(e) };
  }
}

/** A RAW that `sortRawsOf` filed, or could not: where it was, and what became of it. */
type SortedRaw = { raw: FileMeta; outcome: RawSortOutcome };

/**
 * File the RAWs among `files`, and those `files` are the pictures of, each under its picture when their capture
 * times show the two to be one shot. A RAW in the library goes only under a picture in its own folder, so no
 * album loses a picture it shows. The folders are not listed: a RAW and a picture that have only their name
 * in common are paired when the RAW arrives (`raw --sort`). Answers the RAWs filed, and those that failed.
 */
export async function sortRawsOf(cmd: Command, files: FileMeta[]): Promise<SortedRaw[]> {
  const targets = files.filter((file) => file.takenAt && !file.sourceId && (isRaw(file) || isPicture(file)));
  if (targets.length === 0) return [];
  const source = await partnerSource(cmd, targets, { folders: false });
  const raws = new Map<string, FileMeta>();
  for (const target of targets) {
    const shots = isRaw(target) ? [target] : (await findPartners(source, target)).filter(isShot).map((partner) => partner.meta);
    for (const raw of shots) raws.set(raw.id, raw);
  }
  const sorted: SortedRaw[] = [];
  for (const raw of raws.values()) {
    const best = (await findPartners(source, raw)).find(isShot);
    if (!best || (isLibraryPath(raw.path) && dirname(best.path) !== dirname(raw.path))) continue;
    const outcome = await sortRaw(cmd, source, raw);
    if (outcome.action === 'sorted' || outcome.action === 'error') sorted.push({ raw, outcome });
  }
  return sorted;
}
