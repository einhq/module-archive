/**
 * The address of a person, an album, a location or a camera: the last part of its path, a slug of its
 * name (`@archive/people/slug`), under the folder of its kind. Whatever changes a name goes through
 * `followName`, so the slug follows; `renameNode` gives a node a slug of its own.
 *
 * A node keeps its id when it moves, so what names it by id needs nothing. What names it by path
 * follows: the softlinks to it and into it, those named after it with their names, the other halves of its
 * relations, and what keeps its path otherwise (`KEEPERS`).
 */
import { TRIPS_FILE } from '@archive/location/track-trips';
import { TRIP_ATTR } from '@archive/media/trip-album';
import { ALBUMS_ROOT, CAMERAS_ROOT, LOCATIONS_ROOT, PEOPLE_ROOT } from '@archive/paths';
import { slugifyCameraName, slugifyName, styledSlugs } from '@archive/people/slug';
import type { Slugify } from '@archive/people/slug';
import type { NodeRename } from '@archive/rename/api';
import type { AttrCondition, Command, NodeQuery, NodeQueryCursor, NodeQueryEntry } from '@ein/client';
import { readFormerUsers, repointFormerUsers, verifyAccess } from '@ein/client';
import { basename, dirname } from '@std/path';

type Vfs = Command['sys']['vfs'];
type Access = Command['access'];
type Attrs = Record<string, unknown>;

/** The kinds of node whose slug is made of their name: their node types. */
export type NamedKind = 'person' | 'album' | 'location' | 'camera';

/** The folder each kind is kept in, and what makes its slugs. */
const KINDS: Record<NamedKind, { root: string; slugify: Slugify }> = {
  person: { root: PEOPLE_ROOT, slugify: slugifyName },
  album: { root: ALBUMS_ROOT, slugify: slugifyName },
  location: { root: LOCATIONS_ROOT, slugify: slugifyName },
  camera: { root: CAMERAS_ROOT, slugify: slugifyCameraName },
};

/** The folder the nodes of a kind are kept in. */
export const rootOf = (kind: NamedKind): string => KINDS[kind].root;

const kindOf = (type: string): NamedKind | undefined => Object.hasOwn(KINDS, type) ? type as NamedKind : undefined;

/** How many nodes one read of what keeps a path takes. */
const PAGE = 1000;

/** Something that keeps the path of a node other than in a softlink: how many of it do, and all of them given another. */
type Keeper = {
  count: (vfs: Vfs, access: Access, path: string) => Promise<number>;
  repoint: (vfs: Vfs, access: Access, from: string, to: string) => Promise<number>;
};

/** `value` with the path `to` for `from` in any text in it that is that path. */
const withPath = <T>(value: T, from: string, to: string): T => JSON.parse(JSON.stringify(value).replaceAll(JSON.stringify(from), JSON.stringify(to)));

/** The nodes of `type` that keep it in the attribute `ref`; `attr` is the whole of the attribute that is in. */
const inAttr = (type: string, attr: string, ref: AttrCondition['ref']): Keeper => {
  const naming = (path: string): Pick<NodeQuery, 'types' | 'where'> => ({ types: [type], where: [{ ref, op: 'eq', value: path }] });
  return {
    count: async (vfs, access, path) => (await vfs.aggregate(access, { ...naming(path), group: [{ column: 'type' }] })).reduce((total, bucket) => total + bucket.count, 0),
    repoint: async (vfs, access, from, to) => {
      for (let changed = 0;;) {
        // A node that is written no longer matches, so each read is of the ones left.
        const rows = await vfs.query(access, { ...naming(from), limit: PAGE });
        if (rows.length === 0) return changed;
        const written = await vfs.updateEach(
          access,
          rows.map((row) => ({ ref: row.absPath, follow: false, attrs: { [attr]: withPath((row.node.attrs as Attrs)[attr], from, to) } })),
        );
        for (const outcome of written) if (outcome.status === 'rejected') throw outcome.reason;
        changed += rows.length;
      }
    },
  };
};

/** The deleted accounts whose person it is (`/etc/former-users.yaml`). */
const FORMER_USERS: Keeper = {
  count: async (vfs, _access, path) => [...(await readFormerUsers(vfs)).values()].filter((user) => user.personPath === path).length,
  repoint: (vfs, _access, from, to) => repointFormerUsers(vfs, from, to),
};

/** Every node a query matches, a page at a time. */
async function* everyOne(vfs: Vfs, access: Access, query: Pick<NodeQuery, 'types' | 'where'>): AsyncGenerator<NodeQueryEntry> {
  let after: NodeQueryCursor | undefined;
  for (;;) {
    const rows = await vfs.query(access, { ...query, after, limit: PAGE });
    yield* rows;
    if (rows.length < PAGE) return;
    after = { value: rows[rows.length - 1].sortValue, id: rows[rows.length - 1].id };
  }
}

/** The trips kept of each track that name `path`, and the albums made of a trip that do. */
const tripsNaming = async (vfs: Vfs, access: Access, path: string): Promise<{ files: string[]; albums: NodeQueryEntry[] }> => {
  const naming = { files: [] as string[], albums: [] as NodeQueryEntry[] };
  for await (const track of everyOne(vfs, access, { types: ['track'] })) {
    const file = `${track.absPath}/${TRIPS_FILE}`;
    if (!(await vfs.exists(access, file))) continue;
    const handle = await vfs.open(access, file, { mode: 'r' });
    try {
      if ((await new Response(handle.readable).text()).includes(JSON.stringify(path))) naming.files.push(file);
    } finally {
      await handle.close();
    }
  }
  for await (const album of everyOne(vfs, access, { types: ['album'], where: [{ ref: { path: [TRIP_ATTR, 'trackId'] }, op: 'exists' }] })) {
    if (JSON.stringify((album.node.attrs as Attrs)[TRIP_ATTR]).includes(JSON.stringify(path))) naming.albums.push(album);
  }
  return naming;
};

/** The trips of the tracks and the albums made of them, which say where each stay was and which albums a trip may be in. */
const TRIPS: Keeper = {
  count: async (vfs, access, path) => {
    const { files, albums } = await tripsNaming(vfs, access, path);
    return files.length + albums.length;
  },
  repoint: async (vfs, access, from, to) => {
    const { files, albums } = await tripsNaming(vfs, access, from);
    for (const file of files) await vfs.rewrite(access, file, (text) => JSON.stringify(withPath(JSON.parse(text), from, to)));
    for (const { absPath, node } of albums) await vfs.update(access, absPath, { attrs: { [TRIP_ATTR]: withPath((node.attrs as Attrs)[TRIP_ATTR], from, to) } });
    return files.length + albums.length;
  },
};

/** What keeps the path of one of each kind. */
const KEEPERS: Record<NamedKind, Keeper[]> = {
  person: [FORMER_USERS],
  album: [TRIPS],
  location: [inAttr('album', 'autoAlbum', { path: ['autoAlbum', 'locationPath'] }), TRIPS],
  camera: [inAttr('file', 'cameraPath', 'cameraPath')],
};

/** The links to a node that are read at most: more than one has. */
export const LINK_LIMIT = 100_000;

/**
 * The access what names a node is re-pointed with: the caller's, for the record, that reaches all of
 * it, also what the caller may not see or change, since a link left behind would lead nowhere. The
 * caller has to be one who may write the node (`assertMayRename`), or remove it where it goes.
 */
export const reachingAll = (access: Access): Access => ({ ...access, admin: true, seesHidden: true });

/** Whether something has `path`, also what the caller may not see. */
export const isTaken = (vfs: Vfs, access: Access, path: string): Promise<boolean> => vfs.exists(reachingAll(access), path, { follow: false });

/** `base`, else `base-2`, `base-3`, … — the first name free under `parent`. */
export const uniqueSlug = async (vfs: Vfs, access: Access, parent: string, base: string): Promise<string> => {
  for (let n = 1; n < 1000; n++) {
    const candidate = n === 1 ? base : `${base}-${n}`;
    if (!(await isTaken(vfs, access, `${parent}/${candidate}`))) return candidate;
  }
  throw new Error(`could not find a free slug for ${base}`);
};

const assertMayRename = (access: Access, path: string, node: { props: Parameters<typeof verifyAccess>[1] }): void => {
  if (!verifyAccess(access, node.props, 'w')) throw new Error(`${path}: you may not change it`);
};

/** Give all that keeps the path `from` of one of `kind` the path `to`, and answer how many did. */
const repointKept = async (vfs: Vfs, access: Access, kind: NamedKind, from: string, to: string): Promise<number> => {
  let changed = 0;
  for (const keeper of KEEPERS[kind]) changed += await keeper.repoint(vfs, access, from, to);
  return changed;
};

/** How many `repointKept` would change. */
const countKept = async (vfs: Vfs, access: Access, kind: NamedKind, path: string): Promise<number> => {
  let kept = 0;
  for (const keeper of KEEPERS[kind]) kept += await keeper.count(vfs, access, path);
  return kept;
};

type Moved = Pick<NodeRename, 'links' | 'linksRenamed' | 'kept'>;

/**
 * Move the node of `kind` at `from` to `to`, with all that names it by path. What `KEEPERS` has
 * comes first and the node last, with its softlinks in one transaction: cut short, a rename leaves the node at its
 * old slug, and made again it does the rest. One that fails is undone.
 */
export const moveNamed = async (vfs: Vfs, access: Access, kind: NamedKind, from: string, to: string): Promise<Moved> => {
  const mover = reachingAll(access);
  try {
    const kept = await repointKept(vfs, mover, kind, from, to);
    const [moved] = await vfs.renameMany(mover, [{ from, to }], { failIfExists: true, renameLinks: true });
    if (moved.status === 'rejected') throw moved.reason;
    return { links: moved.value.relinked, linksRenamed: moved.value.linksRenamed ?? 0, kept };
  } catch (error) {
    await repointKept(vfs, mover, kind, to, from).catch(() => {});
    throw error;
  }
};

/** The slug a name gives one of `kind`; throws for a name without a letter or digit, which gives none. */
export const slugOf = (kind: NamedKind, name: string): string => {
  const slug = KINDS[kind].slugify(name);
  if (!slug) throw new Error(`could not derive a slug from "${name}" — pass an explicit slug`);
  return slug;
};

/** `/archive/<folder of the kind>/<slug>`, free, for a new one of `kind` named `name`; `fallback` is the slug of a name that gives none. */
export const freePathFor = async (vfs: Vfs, access: Access, kind: NamedKind, name: string, fallback: string, root = rootOf(kind)): Promise<string> =>
  `${root}/${await uniqueSlug(vfs, access, root, KINDS[kind].slugify(name) || fallback)}`;

/** The slug at `path` where `name` gives it, numbered or not; else the first free one that it gives. */
const slugOfName = async (vfs: Vfs, access: Access, kind: NamedKind, path: string, name: string): Promise<string> => {
  const stem = slugOf(kind, name), own = basename(path);
  return own.startsWith(stem) && /^(-\d+)?$/.test(own.slice(stem.length)) ? own : await uniqueSlug(vfs, access, rootOf(kind), stem);
};

/**
 * The slug of the node at `path` as its name gives it now, or as `slug` says, written in the style of
 * its kind: the one it has where that is it, numbered or not.
 */
export const slugFor = async (vfs: Vfs, access: Access, kind: NamedKind, path: string, slug?: string): Promise<string> => {
  if (slug !== undefined) return slugOf(kind, slug);
  return await slugOfName(vfs, access, kind, path, (await vfs.get<{ name?: string }>(access, path, { follow: false })).attrs.name ?? '');
};

/**
 * Give the node of `kind` at `path` the slug `slug`, moving it there with all that names it
 * (`moveNamed`). `dryRun` changes nothing, and answers what would change.
 */
export const renameNode = async (
  vfs: Vfs,
  access: Access,
  kind: NamedKind,
  path: string,
  slug: string,
  opts: { dryRun?: boolean; listLinks?: boolean } = {},
): Promise<NodeRename> => {
  const node = await vfs.get<{ name?: string }>(access, path, { follow: false });
  const root = rootOf(kind);
  if (node.type !== kind) throw new Error(`${path}: not ${kind === 'album' ? 'an' : 'a'} ${kind} node (is ${node.type})`);
  if (dirname(path) !== root) throw new Error(`${path}: not directly under ${root}`);
  assertMayRename(access, path, node);

  const to = `${root}/${slug}`;
  if (to === path) throw new Error(`${path}: is the slug it has`);
  if (await isTaken(vfs, access, to)) throw new Error(`${to}: taken`);

  const linksSeenBy = async (seer: Access) =>
    (await vfs.findLinksUnder(seer, [path], LINK_LIMIT, { listed: true })).map((link) => {
      const renamed = link.target === path && basename(link.absPath) === basename(path) && !link.absPath.startsWith(`${path}/`);
      return { path: link.absPath, ...(renamed ? { to: `${dirname(link.absPath)}/${slug}` } : {}) };
    });
  // Every link follows and is counted; those listed are the ones the caller may see.
  const linkList = opts.listLinks ? { linkList: await linksSeenBy(access) } : {};
  const would = async (): Promise<Moved> => {
    const links = await linksSeenBy(reachingAll(access));
    return { links: links.length, linksRenamed: links.filter((link) => link.to).length, kept: await countKept(vfs, reachingAll(access), kind, path) };
  };
  const moved = opts.dryRun ? await would() : await moveNamed(vfs, access, kind, path, to);
  return { id: node.id, name: node.attrs.name ?? basename(path), from: path, to, ...moved, ...linkList };
};

/** The nodes of `kind` whose slug is not in the style of their kind, and the one each gets. */
export const unstyled = async (vfs: Vfs, access: Access, kind: NamedKind): Promise<{ path: string; slug: string }[]> => {
  const root = rootOf(kind);
  const nodes = (await vfs.children<{ name?: string }>(access, root)).filter((child) => child.node.type === kind);
  const styled = styledSlugs(nodes.map((child) => ({ slug: child.name, name: child.node.attrs.name })), KINDS[kind].slugify);
  return [...styled].filter(([from, to]) => from !== to).map(([from, slug]) => ({ path: `${root}/${from}`, slug }));
};

/**
 * Have the slug of the node at `path` follow its name, which was `before` and is written as `name`
 * now, and answer where the node is. It stays where it is when the name is the one it had or gives no
 * slug, and when it is no named node of the archive: a suggested album, an unnamed person.
 */
export const followName = async (vfs: Vfs, access: Access, path: string, before: { id: string; type: string; attrs: object }, name: unknown): Promise<string> => {
  const kind = kindOf(before.type);
  if (!kind || typeof name !== 'string' || name === (before.attrs as { name?: unknown }).name || !KINDS[kind].slugify(name)) return path;
  const root = rootOf(kind);
  const own = dirname(path) === root ? path : (await vfs.resolveIdPaths(access, [before.id])).get(before.id)?.find((each) => dirname(each) === root);
  if (!own) return path;
  try {
    const slug = await slugOfName(vfs, access, kind, own, name);
    return slug === basename(own) ? path : (await renameNode(vfs, access, kind, own, slug)).to;
  } catch (error) {
    throw new Error(`${path}: the name is saved, but its slug did not follow: ${error instanceof Error ? error.message : String(error)}`);
  }
};
