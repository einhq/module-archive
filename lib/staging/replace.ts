/**
 * Putting a staged file in the place of a library photo: `staging replace`. The library has only a small
 * copy of a picture, video or recording, and the original turns up in staging: the original goes into the
 * album where the copy was, and the copy goes to the trash.
 *
 * What a person said of the copy is said of the original too, as far as that has nothing of its own
 * (`@archive/media/merge-duplicates`), and it is shared as the copy was. All that led to the copy leads to
 * the original, whoever made it: the albums that show it and their covers, everyone's stars, the stacks
 * it is in, the portraits cut from it and the share links that open it (`@archive/media/take-over`).
 *
 * One call is one decision with one journal entry (`replace`), made before anything changes, which
 * `staging undo` takes (`@archive/staging/trail-undo-replace`). What it is refused for is looked at first
 * (`planReplacement`), and a replacement that fails half-way is undone at once.
 */
import type { MergeField } from '@archive/media/api';
import { takeName } from '@archive/media/free-name';
import { fillKept, type MergePlan, planMerge } from '@archive/media/merge-duplicates';
import { hasSetTurns, isHeld, type SpeakerAttrs, type SpeakersDirAttrs, speakersPathOf } from '@archive/media/speakers';
import { albumsShowing, announceMembers, dropDoubles, leadPortraits, moveShareLinks, moveTo, restack, shareLinksTo, takeOver } from '@archive/media/take-over';
import { isLibraryPath } from '@archive/paths';
import { takenNames } from '@archive/sources';
import type { GroupSnapshot, StagingReplaceResult } from '@archive/staging/api';
import { forgetStaged, refreshReferences } from '@archive/staging/duplicates';
import { assertMovable, assertNoLinks } from '@archive/staging/file';
import { createJournalEntry, finishJournalEntry, journalTitle, undoJournalEntries } from '@archive/staging/journal';
import { recordLeft } from '@archive/staging/left-groups';
import { leaveSuggestedAlbums, snapshotGroups } from '@archive/staging/membership';
import { printKindOf } from '@archive/staging/near-candidates';
import { idsAt } from '@archive/staging/nodes-at';
import { PINNED_ATTR } from '@archive/staging/ownership';
import { groupsDirOf, stagedPlace } from '@archive/staging/paths';
import { storeFinder } from '@archive/staging/stores';
import { READER } from '@archive/staging/trail';
import { type Command, isAdmin, isHiddenMode, type Node, shq, verifyAccess } from '@ein/client';
import { basename, dirname } from '@std/path';
import { monotonicUlid } from '@std/ulid';

type Vfs = Command['sys']['vfs'];
type Access = Command['access'];

const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error);

/** A picture, video or recording, by the one path it has. */
type Media = { id: string; path: string; props: Node['props']; attrs: Record<string, unknown> };

/** A replacement as planned: what takes whose place, and all that changes with it. */
type Replacement = {
  photo: Media;
  file: Media;
  category: string;
  groupsDir: string;
  groups: GroupSnapshot[];
  /** The folder the photo is in, by id; the path the file is to have there, and one that is free while the photo is there too. */
  folder: string;
  to: string;
  meanwhile: string;
  /** The album the folder is, or belongs to. */
  album?: { id: string; path: string; title: string };
  albums: Awaited<ReturnType<typeof albumsShowing>>;
  merge: MergePlan;
  /** The share links that open the photo, by id. */
  links: string[];
};

const readMedia = async (vfs: Vfs, access: Access, path: string): Promise<Media> => {
  const node = await vfs.get<Record<string, unknown>>(access, path, { follow: false });
  if (node.props.softlink !== undefined) throw new Error(`${path} is a link: name what it leads to`);
  if (node.type !== 'file' || node.attrs.sourceId !== undefined || printKindOf(node.attrs.mimetype) === undefined) throw new Error(`not a photo, video or recording: ${path}`);
  const paths = (await vfs.resolveIdPaths(READER, [node.id])).get(node.id) ?? [];
  if (paths.length !== 1 || paths[0] !== path) throw new Error(`${path} has another path too, or is reached through a link: it cannot be replaced there`);
  return { id: node.id, path, props: node.props, attrs: node.attrs };
};

/** What the media module notes on a transcript and on a video's chapters when a person made them what they are. */
type ByHand = { editedAt?: string; handAdded?: number[]; handRemoved?: number[] };

/** What a person said of `photo` that belongs to its own words, voices or frames, and no other file is told: undefined when nothing. */
const saidOnlyOf = async (vfs: Vfs, access: Access, photo: Media): Promise<string | undefined> => {
  if (photo.attrs.textManual === true) return 'somebody wrote the text in it by hand';
  const of = async (name: string) => (await vfs.get<ByHand>(access, `${photo.path}/metadata/${name}`).catch(() => undefined))?.attrs;
  const [transcript, chapters] = await Promise.all([of('transcript'), of('chapters')]);
  if (transcript?.editedAt) return 'somebody wrote or corrected what is said in it';
  if (chapters?.handAdded?.length || chapters?.handRemoved?.length) return 'somebody set its chapters by hand';
  const speakersPath = speakersPathOf(photo.path);
  if (!(await vfs.exists(access, speakersPath))) return undefined;
  const { clearedTurns } = (await vfs.get<SpeakersDirAttrs>(access, speakersPath)).attrs;
  const voices = await vfs.children<SpeakerAttrs>(access, speakersPath);
  const isSaid = !!clearedTurns?.length || voices.some(({ node }) => isHeld(node.attrs) || hasSetTurns(node.attrs));
  return isSaid ? 'somebody said who speaks in it' : undefined;
};

/**
 * Plan putting the file at `filePath`, staged by `user`, in the place of the library photo at `photoPath`,
 * reading only. Refused for what is not one of `user`'s staged files or not in the library, for two of
 * different kinds or with the same bytes, for one the caller may not change or move, and for what would be lost: a word
 * about the photo that the file cannot be told, or a link to it only somebody else may move.
 */
const planReplacement = async (cmd: Command, user: string, photoPath: string, filePath: string): Promise<Replacement> => {
  const { sys: { vfs }, access } = cmd;
  const place = stagedPlace(filePath);
  const groupsDir = groupsDirOf(filePath);
  if (place?.user !== user || groupsDir === undefined) throw new Error(`not a file staged by ${user}: ${filePath}`);
  if (!isLibraryPath(photoPath)) throw new Error(`not in the library: ${photoPath}`);
  await assertNoLinks(vfs, access, [filePath]);
  await assertMovable(vfs, access, [filePath]);
  const [photo, file] = [await readMedia(vfs, access, photoPath), await readMedia(vfs, access, filePath)];
  if (printKindOf(photo.attrs.mimetype) !== printKindOf(file.attrs.mimetype)) throw new Error(`${filePath} and ${photoPath} are not of one kind`);
  if (photo.attrs.sha256 !== undefined && photo.attrs.sha256 === file.attrs.sha256) {
    throw new Error(`${filePath} is the same file as ${photoPath}, byte for byte: keep the one in the library`);
  }

  const folderPath = dirname(photo.path);
  const folder = await vfs.get(access, folderPath);
  const isOpen = verifyAccess(access, folder.props, 'w') && verifyAccess(access, folder.props, 'x');
  if (!isOpen || !verifyAccess(access, photo.props, 'w')) throw new Error(`you may not change ${isOpen ? photo.path : folderPath}`);
  const stores = new Set([photo.path, file.path, cmd.env.HOME ?? '/'].map(storeFinder(vfs, access)));
  if (stores.size > 1) throw new Error(`${folderPath} is on other storage than ${file.path}: file that into the album, and put ${basename(photo.path)} in the trash`);
  const said = await saidOnlyOf(vfs, access, photo);
  if (said !== undefined) throw new Error(`${said}, which would be lost with ${photo.path}`);
  const links = await shareLinksTo(vfs, photo.id);
  if (!isAdmin(access) && links.some((link) => link.isTheirs && link.createdBy !== access.uid)) {
    throw new Error(`a share link opens ${photo.path} that only whoever made it can move`);
  }

  const merge = await planMerge(cmd, [{ keep: file.path, drops: [photo.path] }], new Map([photo, file].map((each) => [each.path, each])), { takesPlace: true });
  const groups = await snapshotGroups(vfs, access, [file.path], groupsDir);
  const albums = await albumsShowing(vfs, [photo.path]);
  const own = albums.find((album) => !album.isLinked);
  const name = own && (await vfs.get<{ name?: unknown }>(access, own.path)).attrs.name;
  const names = await takenNames(vfs, access, folderPath);
  const others = new Set([...names].filter((each) => each !== basename(photo.path)));
  return {
    photo,
    file,
    category: place.category,
    groupsDir,
    groups,
    folder: folder.id,
    to: `${folderPath}/${takeName(basename(file.path), others)}`,
    meanwhile: `${folderPath}/${takeName(basename(file.path), names)}`,
    ...(own ? { album: { id: own.id, path: own.path, title: typeof name === 'string' && name ? name : basename(own.path) } } : {}),
    albums,
    merge,
    links: links.map((link) => link.id),
  };
};

const run = async (cmd: Command, command: string): Promise<void> => {
  const result = await cmd.execute(command);
  if (result.code !== 0) throw new Error(result.stderr.trim() || `${command.split(' ')[0]} failed`);
};

/**
 * Carry out `plan` for the decision `cmd` acts for, the photo going to the trash batch `batch`, which is called `label`:
 *
 * 1. the file leaves its suggested groups, is shared as the photo is, hidden and held apart when that
 *    is, and is told what a person said of the photo;
 * 2. it goes into the photo's folder, beside it, and takes its place in the stacks and for the share links, which
 *    only their makers could move once the photo is in a trash;
 * 3. the photo goes there, and all that leads to it leads to the file;
 * 4. the duplicate findings of what is left in staging are decided again.
 */
const carryOut = async (cmd: Command, user: string, plan: Replacement, batch: string, label: string): Promise<void> => {
  const { sys: { vfs }, access } = cmd;
  const { photo, file, to, meanwhile, albums } = plan;
  // Links and stacks follow whoever made them, as they do when a file is moved.
  const server: Access = { ...access, admin: true, seesHidden: true };
  await leaveSuggestedAlbums(vfs, access, [file.path], plan.groupsDir);
  const more = `${photo.attrs[PINNED_ATTR] === true ? ' --pin' : ''}${isHiddenMode(photo.props.mode) ? ' --hide' : ''}`;
  await run(cmd, `access-set -L --reference ${shq(photo.path)}${more} ${shq(file.path)}`);
  await fillKept(cmd, plan.merge);
  await dropDoubles(vfs, server, file.path, photo.path);

  await moveTo(vfs, access, file.id, file.path, meanwhile);
  await restack(vfs, server, albums, photo.id, file.id);
  const [refused] = await moveShareLinks(cmd, plan.links, meanwhile);
  if (refused) throw new Error(refused.error);

  if ((await idsAt(vfs, READER, [photo.path])).get(photo.path) !== photo.id) throw new Error(`something else is at ${photo.path} now`);
  await run(cmd, `trash put --batch=${batch} --label ${shq(label)} ${shq(photo.path)}`);
  await takeOver(vfs, access, file.id, meanwhile, photo.path, to);
  await leadPortraits(vfs, server, to);
  await announceMembers(vfs, albums.filter((album) => album.isLinked));

  await forgetStaged(cmd, [{ id: file.id, from: file.path, to }]);
  if (typeof photo.attrs.sha256 === 'string') await refreshReferences(cmd, user, [photo.attrs.sha256]);
};

/**
 * Put the file at `filePath`, staged by the caller, `user`, in the place of the library photo at `photoPath`,
 * which goes to the caller's trash, as one decision `staging undo` takes back. One that fails is undone before it
 * throws, or says how to undo it. A dry run says where the file would be and what it would be told.
 */
export const replacePhoto = async (cmd: Command, user: string, photoPath: string, filePath: string, dryRun = false): Promise<StagingReplaceResult> => {
  const { vfs } = cmd.sys;
  // What the plan writes when it is carried out has the decision's id too.
  const deciding = cmd.forDecision(monotonicUlid());
  const plan = await planReplacement(deciding, user, photoPath, filePath);
  const { photo, file, album } = plan;
  const filled: MergeField[] = plan.merge.sets[0].merged;
  if (dryRun) return { ok: true, dryRun, path: plan.to, replaced: photo.path, filled, journal: null, batch: null };

  const batch = monotonicUlid();
  // The journal is read while hidden things are not shown.
  const title = album ? await journalTitle(vfs, cmd.access, album.path, album.title) : basename(dirname(photo.path));
  const [name, fileName] = await Promise.all([photo, file].map(({ path }) => journalTitle(vfs, cmd.access, path, basename(path), 'a file')));
  const entry = await createJournalEntry(vfs, deciding.access, user, {
    category: plan.category,
    action: 'replace',
    files: 1,
    summary: `${fileName} → ${title}, in place of ${name}`,
    ...(album ? { albums: [album.id] } : {}),
    batches: [batch],
  });
  try {
    const { id, path } = photo;
    await recordLeft(vfs, cmd.access, entry.node, plan.groups, {
      into: plan.folder,
      replaced: { photo: { id, path }, file: { id: file.id, path: file.path }, links: plan.links },
    });
    await carryOut(deciding, user, plan, batch, `${name} from ${title}: replaced`);
  } catch (error) {
    await finishJournalEntry(vfs, deciding.access, entry, { state: 'partial' });
    const { failed } = await undoJournalEntries(cmd, user, [entry.id]);
    throw new Error(
      failed.length === 0 ? `nothing was replaced: ${messageOf(error)}` : `${messageOf(error)}; ${failed[0].reason}: staging undo ${entry.id} puts ${name} back`,
    );
  }
  await finishJournalEntry(vfs, deciding.access, entry, { state: 'done' });
  return { ok: true, dryRun, path: plan.to, replaced: photo.path, filled, journal: entry.id, batch };
};
