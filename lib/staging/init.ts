/**
 * `staging init`: make one user's staging area whole, and keep it so.
 *
 * 1. `staging/` and each of `STAGING_DIRS` are directories owned as the home is, mode 0700, and
 *    `staging/` is unlisted (`UNLISTED_ATTR`), so the library's views leave out what it holds, and
 *    wants the processing `STAGING_PROCESSING` names (`PROCESSING_ATTR`).
 * 2. The default category exists, and every other directory under `files/` is a category: one
 *    without settings is adopted with its name for a label. Each category has its directory of
 *    groups under `albums/`, owned and private the same way.
 * 3. Unless only the layout is asked for, what does not belong where it is moves, with every link
 *    to it following (`renameMany`): an entry of `files/` that is not a directory into the
 *    default category's loose batch; an entry of `albums/` that is not a directory (a group from
 *    before categories) into the default category's groups. A name taken there gets `-2`, `-3`, … before its extension. With `idleMs`,
 *    a loose file of `files/` changed more recently than that stays where it is (`recent`), since
 *    a copy still being written by path would break if it moved.
 * 4. Run by an administrator, and unless only the layout is asked for, the staged files and folders
 *    of the library's default owner that a record of the server's says were the home's owner's when they were
 *    filed are given back to them, private (`giveBack`): an undo by a plan that was cut off leaves them so, and
 *    their owner could not file them again. Anything else that is someone else's stays theirs: a member can
 *    move a picture they may write here. An administrator gives those with `staging-owner-repair`.
 *
 * On an area already whole it reads and writes nothing else. With `dryRun` it writes nothing and
 * answers what it would do.
 */
import type { StagingInitUser } from '@archive/staging/api';
import type { Command } from '@ein/client';
import { accessOfUser, isAdmin, PROCESSING_ATTR, UNLISTED_ATTR } from '@ein/client';
import { USERS_PATH } from '@ein/paths';
import { CATEGORY_ATTR, newCategorySettings, readCategories } from '@archive/staging/category';
import { defaultOwnerOf, everFiledBy, giveBack, othersIn, returnable } from '@archive/staging/ownership';
import { DEFAULT_CATEGORY, STAGING_DIRS, STAGING_MODE, STAGING_PROCESSING, stagingRoots } from '@archive/staging/paths';

type Vfs = Command['sys']['vfs'];
type Access = Command['access'];

/** Where the loose entries of `files/` go in the default category when no batch is named. */
const DEFAULT_LOOSE_BATCH = 'unsorted';

/** Entries read from a directory per page. */
const PAGE = 1000;

type InitOptions = {
  /** The default category's directory the loose entries of `files/` move into. */
  looseBatch?: string;
  /** Report what would be done, and do none of it. */
  dryRun?: boolean;
  /** Only the directories and categories (steps 1 and 2): nothing moves. */
  layoutOnly?: boolean;
  /** Leave the loose entries of `files/` changed within this many milliseconds. */
  idleMs?: number;
};

/** `name`, or `name-2`, `name-3`, … before its extension — the first not in `used`, which it joins. */
const freeName = (name: string, used: Set<string>): string => {
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  let candidate = name;
  for (let n = 2; used.has(candidate); n++) candidate = `${stem}-${n}${ext}`;
  used.add(candidate);
  return candidate;
};

/** Every child of `path` in name order, a page at a time; none when it does not exist. */
const allChildren = async (vfs: Vfs, access: Access, path: string) => {
  if (!(await vfs.exists(access, path))) return [];
  const entries = [];
  let after: string | undefined;
  while (true) {
    const page = await vfs.children(access, path, { page: { limit: PAGE, ...(after !== undefined ? { after } : {}) } });
    entries.push(...page);
    if (page.length < PAGE) return entries;
    after = page[page.length - 1].name;
  }
};

/**
 * Every user who has a staging area. One is made where it is first needed (the Staging page, an
 * import, a route or family tree staged), never for all, so an account nobody uses keeps an empty
 * home that can go when it is disabled.
 */
export const stagingUsers = async (vfs: Vfs, access: Access): Promise<string[]> => {
  const accounts = (await vfs.children(access, USERS_PATH)).filter((entry) => entry.node.type === 'user').map((entry) => entry.name);
  const staged = await Promise.all(accounts.map((user) => vfs.exists(access, stagingRoots(user).stagingPath, { follow: false })));
  return accounts.filter((_, i) => staged[i]);
};

/** Make `user`'s staging area whole (see the file's comment), or say what that would take. */
export const initStaging = async (vfs: Vfs, access: Access, user: string, options: InitOptions = {}): Promise<StagingInitUser> => {
  const roots = stagingRoots(user);
  const looseBatch = options.looseBatch ?? DEFAULT_LOOSE_BATCH;
  if (!looseBatch || looseBatch === '.' || looseBatch === '..' || looseBatch.includes('/')) throw new Error(`invalid loose batch '${looseBatch}'`);
  const dryRun = options.dryRun === true;
  const answer: StagingInitUser = { user, created: [], repaired: [], adopted: [], moved: 0, movedTo: null, recent: 0, groups: 0, relinked: 0, givenBack: 0, failed: [] };

  const home = await vfs.get(access, roots.homePath);
  const owner = { uid: home.props.uid, gid: home.props.gid, mode: STAGING_MODE };

  /**
   * `parent/name` as a private directory of the home's owner: made with `attrs`, or its props put
   * right. `marks` are attrs it carries however it was made, written where they differ.
   */
  const ensureDir = async (parent: string, name: string, attrs?: Record<string, unknown>, marks: Record<string, unknown> = {}): Promise<void> => {
    const path = `${parent}/${name}`;
    const node = await vfs.get(access, path, { follow: false }).catch(() => undefined);
    if (!node) {
      answer.created.push(path);
      if (!dryRun) await vfs.ensure(access, 'directory', parent, name, { props: owner, attrs: { ...attrs, ...marks } });
      return;
    }
    if (node.type !== 'directory') throw new Error(`not a directory: ${path}`);
    const owned = node.props.uid === owner.uid && node.props.gid === owner.gid && (node.props.mode & 0o7777) === STAGING_MODE;
    const marked = Object.entries(marks).every(([key, value]) => JSON.stringify(node.attrs[key]) === JSON.stringify(value));
    if (!owned || !marked) {
      answer.repaired.push(path);
      if (!dryRun) await vfs.update(access, path, { ...(owned ? {} : { props: owner }), ...(marked ? {} : { attrs: marks }) });
    }
  };

  await ensureDir(roots.homePath, 'staging', undefined, { [UNLISTED_ATTR]: true, [PROCESSING_ATTR]: STAGING_PROCESSING });
  for (const dir of STAGING_DIRS) await ensureDir(roots.stagingPath, dir);

  const categories = await readCategories(vfs, access, user);
  const inbox = categories.find((category) => category.name === DEFAULT_CATEGORY);
  if (!inbox) await ensureDir(roots.filesPath, DEFAULT_CATEGORY, { [CATEGORY_ATTR]: newCategorySettings(DEFAULT_CATEGORY) });
  for (const category of categories) {
    await ensureDir(roots.filesPath, category.name);
    if (category.attrs[CATEGORY_ATTR] !== undefined) continue;
    if (category.name === DEFAULT_CATEGORY) {
      if (!answer.repaired.includes(category.path)) answer.repaired.push(category.path);
    } else answer.adopted.push(category.path);
    if (!dryRun) await vfs.update(access, category.path, { attrs: { [CATEGORY_ATTR]: newCategorySettings(category.name) } });
  }
  for (const name of new Set([DEFAULT_CATEGORY, ...categories.map((category) => category.name)])) await ensureDir(roots.albumsPath, name);

  if (options.layoutOnly) return answer;

  if (isAdmin(access)) {
    const others = await othersIn(vfs, access, roots.filesPath, owner);
    const defaultOwner = await defaultOwnerOf(vfs, access);
    // A home whose account is gone has nobody to give anything to.
    const member = others.some((each) => each.props.uid === defaultOwner) ? await accessOfUser(vfs, access, user).catch(() => undefined) : undefined;
    if (member) {
      const filed = await everFiledBy(vfs, owner.uid);
      const returning = returnable(others, filed, defaultOwner, member);
      if (dryRun) answer.givenBack = returning.length;
      else {
        // As the member, so what is hidden from them or closed to them under a file stays as it is.
        const { given, failed } = await giveBack(vfs, member, owner, returning, filed);
        answer.givenBack = given.length;
        answer.failed.push(...failed);
      }
    }
  }

  const inboxPath = `${roots.filesPath}/${DEFAULT_CATEGORY}`;
  const moves: { from: string; to: string; kind: 'moved' | 'groups' }[] = [];

  const changedSince = options.idleMs === undefined ? Infinity : Date.now() - options.idleMs;
  const loose = (await allChildren(vfs, access, roots.filesPath))
    .filter((entry) => entry.node.type !== 'directory')
    .filter((entry) => {
      const { birthtime, changetime, modtime } = entry.node.props;
      const idle = Math.max(birthtime.timestamp, changetime.timestamp, modtime.timestamp) <= changedSince;
      if (!idle) answer.recent++;
      return idle;
    });
  if (loose.length > 0) {
    const batchPath = `${inboxPath}/${looseBatch}`;
    await ensureDir(inboxPath, looseBatch);
    answer.movedTo = batchPath;
    const used = new Set((await allChildren(vfs, access, batchPath)).map((entry) => entry.name));
    for (const entry of loose) moves.push({ from: `${roots.filesPath}/${entry.name}`, to: `${batchPath}/${freeName(entry.name, used)}`, kind: 'moved' });
  }

  const looseGroups = (await allChildren(vfs, access, roots.albumsPath)).filter((entry) => entry.node.type !== 'directory');
  if (looseGroups.length > 0) {
    const groupsPath = `${roots.albumsPath}/${DEFAULT_CATEGORY}`;
    const used = new Set((await allChildren(vfs, access, groupsPath)).map((entry) => entry.name));
    for (const entry of looseGroups) moves.push({ from: `${roots.albumsPath}/${entry.name}`, to: `${groupsPath}/${freeName(entry.name, used)}`, kind: 'groups' });
  }

  if (dryRun) {
    for (const move of moves) answer[move.kind]++;
    return answer;
  }
  if (moves.length === 0) return answer;
  const settled = await vfs.renameMany(access, moves.map(({ from, to }) => ({ from, to })), { failIfExists: true });
  settled.forEach((outcome, i) => {
    if (outcome.status === 'fulfilled') {
      answer[moves[i].kind]++;
      answer.relinked += outcome.value.relinked;
    } else {
      answer.failed.push({ path: moves[i].from, error: outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason) });
    }
  });
  return answer;
};
