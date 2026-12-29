/**
 * What the tests of `staging replace` share: an album of a member's with a small copy of a photo they have staged, about
 * which something is said in every way there is, and to which everything leads that can lead to a photo, made by three people.
 */
import { ALBUMS_ROOT, LOCATIONS_ROOT, PEOPLE_ROOT } from '@archive/paths';
import type { AlbumMediaStacks } from '@archive/media/media-stacks';
import { ADMIN_ACCESS, type NodeVFS, testCommands } from '@ein/testing';
import type { ShareLink } from '@ein/api';
import { setCover } from '@ein/client';
import { EVENTS_NODE_PATH, TAGS_ROOT } from '@ein/paths';
import { listing } from './decisions-fixture.ts';
import { BATCH, GROUPS, type Library, withLibrary, withPgLibrary } from './trail-fixture.ts';

/** The album the small copy is in, which is Anna's, and one of another account's that links to it. */
export const COTTAGE = `${ALBUMS_ROOT}/Cottage`;
export const BEST = `${ALBUMS_ROOT}/Best`;
export const SMALL = `${COTTAGE}/dusk-small.jpg`;
export const OTHER = `${COTTAGE}/dawn.jpg`;

/** The file staged in place of `SMALL`, which is the cover of a suggested group. */
export const STAGED = `${BATCH}/lake-0.jpg`;
/** Where it is once it has that place. */
export const PLACED = `${COTTAGE}/lake-0.jpg`;

/**
 * A line for each node under `path`, with all an undo must give back as it was: links without their ids and groups, since it makes some
 * again and a link that is hidden for a while comes back in its folder's group, and stacks without when they were worked out.
 */
export const tree = async (vfs: NodeVFS, path: string): Promise<string[]> => {
  const lines: string[] = [];
  for (const { name, id, type, uid, gid, mode, acl, softlink, attrs } of await listing(vfs, path)) {
    const stacks = attrs.mediaStacks as AlbumMediaStacks | undefined;
    const told = stacks ? { ...attrs, mediaStacks: { groups: stacks.groups, excludedIds: stacks.excludedIds } } : attrs;
    const sorted = Object.fromEntries(Object.entries(told).sort(([a], [b]) => a < b ? -1 : 1));
    const shared = `${softlink === undefined ? `${uid}:${gid}` : uid} ${mode.toString(8)} ${acl.map((entry) => JSON.stringify(entry)).sort().join(' ')}`;
    lines.push(`${path}/${name} ${type} ${softlink === undefined ? id : `-> ${softlink}`} ${shared} ${JSON.stringify(sorted)}`);
    if (softlink === undefined) lines.push(...await tree(vfs, `${path}/${name}`));
  }
  return lines;
};

/** The library, the album in it, and what a test does there. */
export type Shelf = Awaited<ReturnType<typeof openShelf>>;

const openShelf = async (library: Library) => {
  const { vfs, admin, cmd, asAnna, owner, signIn } = library;
  await cmd.shouldSucceed(`user-create berta --uid 3500 && user-passwd berta --new-password secret2 && mkdir -p /dev && mkfile ${EVENTS_NODE_PATH}`);
  const berta = await signIn('berta', 'secret2');
  const asBerta = testCommands(berta);
  await asAnna.shouldSucceed(`mknode -t album ${COTTAGE} --as name=Cottage && access-set ${COTTAGE} --mode=0755 -m g:users:rwx`);
  for (const [path, sha256] of [[SMALL, 'a1'], [OTHER, 'b2']]) await asAnna.shouldSucceed(`mknode -t file ${path} --as mimetype=image/jpeg --as sha256=${sha256}`);
  await vfs.update(ADMIN_ACCESS, STAGED, { attrs: { sha256: 'c3' } });

  // What a person said of it.
  await cmd.shouldSucceed(`mkdir -p ${LOCATIONS_ROOT} && mknode -t location ${LOCATIONS_ROOT}/bay && chmod 0755 ${LOCATIONS_ROOT} ${LOCATIONS_ROOT}/bay`);
  for (const [slug, name] of [['vera', 'Vera'], ['sven', 'Sven']]) await cmd.shouldSucceed(`person-create ${PEOPLE_ROOT}/${slug} --name ${name}`);
  await asAnna.shouldSucceed(
    `file-set-description ${SMALL} --text 'Dusk over the bay' && file-set-time ${SMALL} 2019-06-15 --note 'the clock was a day behind' && label add ${SMALL} bay evening && label add ${STAGED} bay`,
  );
  await asAnna.shouldSucceed(`file-set-photographer ${SMALL} ${PEOPLE_ROOT}/vera`);
  await vfs.create(ADMIN_ACCESS, 'softlink', SMALL, 'location', { props: { ...owner, mode: 0o777, softlink: `${LOCATIONS_ROOT}/bay` } });
  await asBerta.shouldSucceed(`comment add ${SMALL} --body 'Taken from the jetty'`);

  // Who is on it: Vera, named by hand, and Sven, whom the machine found, on the other photo too.
  const face = async (path: string, name: string, slug: string, x: number, personSource: string) => {
    await vfs.ensure(ADMIN_ACCESS, 'directory', path, 'regions', { props: { ...owner, mode: 0o755 } });
    const [file, person] = [await vfs.get(ADMIN_ACCESS, path), await vfs.get(ADMIN_ACCESS, `${PEOPLE_ROOT}/${slug}`)];
    await vfs.create(ADMIN_ACCESS, 'media-region', `${path}/regions`, name, {
      props: { ...owner, mode: 0o755 },
      attrs: { fileId: file.id, faceBox: { x, y: 0.1, width: 0.2, height: 0.2 }, confidence: 0.9, personId: person.id, personSource },
    });
    await vfs.create(ADMIN_ACCESS, 'embedding', `${path}/regions/${name}`, 'embedding', {
      props: { ...owner, mode: 0o755 },
      attrs: { embeddingType: 'face_transface', capacity: 8 },
    });
    await asAnna.shouldSucceed(`echo -n crop > ${path}/regions/${name}/image.avif`);
    return `${path}/regions/${name}/image.avif`;
  };
  const portraits = [await face(SMALL, 'face-0', 'vera', 0.1, 'manual'), await face(SMALL, 'face-1', 'sven', 0.6, 'auto')];
  await face(OTHER, 'face-0', 'sven', 0.1, 'auto');
  for (const [i, slug] of ['vera', 'sven'].entries()) await setCover(vfs, ADMIN_ACCESS, `${PEOPLE_ROOT}/${slug}`, portraits[i]);

  // What leads to it: two albums and their covers, stars, stacks and share links.
  await cmd.shouldSucceed(
    `runas archive 'album create ${BEST} && album add ${BEST} ${SMALL} && album set ${BEST} cover ${SMALL} && album-stack refresh ${BEST} && album-stack separate ${BEST} ${SMALL}'`,
  );
  await asAnna.shouldSucceed(
    `album set ${COTTAGE} cover ${SMALL} && album-stack refresh ${COTTAGE} && album-stack stack ${COTTAGE} ${OTHER} ${SMALL} && album-stack front ${COTTAGE} ${SMALL}`,
  );
  await asBerta.shouldSucceed(`star ${SMALL} && share-link create ${SMALL}`);
  await asAnna.shouldSucceed(`star ${SMALL} ${STAGED} && share-link create ${SMALL}`);

  /** What each share link opens, oldest first. */
  const opened = async () => (await admin.execJson<ShareLink[]>('share-link list')).map((link) => link.path);
  const starsOf = async (user: string) => (await listing(vfs, `/home/${user}/stars`)).map((row) => row.softlink).sort();
  /** Everything a replacement may change, and an undo is to give back. */
  const world = async () => ({
    albums: await tree(vfs, ALBUMS_ROOT),
    inbox: await tree(vfs, BATCH),
    groups: await tree(vfs, GROUPS),
    people: await tree(vfs, PEOPLE_ROOT),
    labels: await tree(vfs, TAGS_ROOT),
    stars: [await starsOf('anna'), await starsOf('berta')],
    opened: await opened(),
    trash: (await listing(vfs, '/home/anna/.trash')).length,
  });
  return { ...library, berta, asBerta, world, opened, starsOf };
};

/** Run `test` on a library of its own that has the album. */
export const withShelf = (test: (shelf: Shelf) => Promise<void>): Promise<void> => withLibrary(async (library) => await test(await openShelf(library)));

/** `withShelf`, on PostgreSQL. */
export const withPgShelf = (test: (shelf: Shelf) => Promise<void>): Promise<void> => withPgLibrary(async (library) => await test(await openShelf(library)));
