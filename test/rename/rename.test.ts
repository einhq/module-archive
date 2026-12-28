/**
 * What a rename takes along, for each kind of node with a slug made of its name (`@archive/rename`),
 * and the slug following the name. Fast tier: an in-memory VFS.
 */

import { assertEquals, assertRejects } from '@std/assert';
import { readFormerUsers } from '@ein/client';
import { ADMIN_ACCESS, createTestVfs, type NodeVFS } from '@ein/testing';
import { ALBUMS_ROOT, CAMERAS_ROOT, LOCATIONS_ROOT, PEOPLE_ROOT } from '@archive/paths';
import { createRelationPair, readRelationDir, type RelationAttrs } from '../../lib/people/genealogy.ts';
import { createUnnamedPerson } from '../../lib/people/person.ts';
import { followName, freePathFor, renameNode, slugFor, uniqueSlug, unstyled } from '../../lib/rename/rename.ts';

type Attrs = Record<string, unknown>;

/** Every folder of `path` that is not there yet. */
const mkdirs = async (vfs: NodeVFS, path: string) => {
  let parent = '/';
  for (const segment of path.split('/').filter(Boolean)) {
    const next = parent === '/' ? `/${segment}` : `${parent}/${segment}`;
    if (!(await vfs.exists(ADMIN_ACCESS, next))) await vfs.create(ADMIN_ACCESS, 'directory', parent, segment, { props: { uid: 1000, gid: 1000, mode: 0o775 } });
    parent = next;
  }
};

const make = async (vfs: NodeVFS, type: string, path: string, attrs: Attrs = {}, props: Attrs = {}) => {
  const at = path.lastIndexOf('/');
  await mkdirs(vfs, path.slice(0, at));
  return await vfs.create(ADMIN_ACCESS, type, path.slice(0, at) || '/', path.slice(at + 1), { props: { uid: 1000, gid: 1000, mode: 0o775, ...props }, attrs });
};

const link = (vfs: NodeVFS, path: string, target: string) => make(vfs, 'softlink', path, {}, { mode: 0o777, softlink: target });

const attrsOf = async (vfs: NodeVFS, path: string) => (await vfs.get<Attrs>(ADMIN_ACCESS, path, { follow: false })).attrs;
const targetOf = async (vfs: NodeVFS, path: string) => (await vfs.get(ADMIN_ACCESS, path, { follow: false })).props.softlink;

const write = async (vfs: NodeVFS, path: string, text: string) => {
  const file = await vfs.open(ADMIN_ACCESS, path, { mode: 'w' });
  await file.write(new TextEncoder().encode(text));
  await file.close();
};

const read = async (vfs: NodeVFS, path: string) => {
  const file = await vfs.open(ADMIN_ACCESS, path, { mode: 'r' });
  try {
    return await new Response(file.readable).text();
  } finally {
    await file.close();
  }
};

Deno.test('uniqueSlug suffixes around collisions', async () => {
  const { vfs, dispose } = await createTestVfs();
  try {
    await mkdirs(vfs, PEOPLE_ROOT);
    assertEquals(await uniqueSlug(vfs, ADMIN_ACCESS, PEOPLE_ROOT, 'anna'), 'anna');

    await vfs.create(ADMIN_ACCESS, 'person', PEOPLE_ROOT, 'anna', {
      props: { uid: 1000, gid: 1000, mode: 0o775 },
      attrs: { name: 'Anna' },
    });
    assertEquals(await uniqueSlug(vfs, ADMIN_ACCESS, PEOPLE_ROOT, 'anna'), 'anna-2');
  } finally {
    await dispose();
  }
});

const makePerson = async (vfs: NodeVFS, slug: string, name: string) => {
  await vfs.create(ADMIN_ACCESS, 'person', PEOPLE_ROOT, slug, { props: { uid: 1000, gid: 1000, mode: 0o775 }, attrs: { name } });
  return `${PEOPLE_ROOT}/${slug}`;
};

/** Anna, her child, partner, home and camera, a photo she is in and took, and an account that was hers. */
const setupFamily = async (vfs: NodeVFS) => {
  await mkdirs(vfs, PEOPLE_ROOT);
  const anna = await makePerson(vfs, 'anna-berg', 'Anna Berg');
  const bo = await makePerson(vfs, 'Bo_Berg', 'Bo Berg');
  const cecilia = await makePerson(vfs, 'cecilia-berg', 'Cecilia Berg');
  const props = { mode: 0o755 };
  for (const dir of ['photo', 'photo/people', 'camera', 'etc']) {
    await vfs.create(ADMIN_ACCESS, 'directory', `/${dir}`.replace(/\/[^/]+$/, '') || '/', dir.split('/').pop()!, { props });
  }
  await createRelationPair(vfs, ADMIN_ACCESS, { aLink: `${cecilia}/parents/anna-berg`, aTarget: anna, bLink: `${anna}/children/cecilia-berg`, bTarget: cecilia });
  await createRelationPair(vfs, ADMIN_ACCESS, { aLink: `${bo}/partners/anna-berg`, aTarget: anna, bLink: `${anna}/partners/Bo_Berg`, bTarget: bo, kind: 'married' });
  await createRelationPair(vfs, ADMIN_ACCESS, { aLink: '/camera/owners/anna-berg', aTarget: anna, bLink: `${anna}/cameras/camera`, bTarget: '/camera' });
  await vfs.create(ADMIN_ACCESS, 'softlink', '/photo/people', 'anna-berg', { props: { mode: 0o777, softlink: anna } });
  await vfs.create(ADMIN_ACCESS, 'softlink', '/photo', 'photographer', { props: { mode: 0o777, softlink: anna } });
  await vfs.create(ADMIN_ACCESS, 'file', '/etc', 'former-users.yaml', { props: { mode: 0o640 } });
  const file = await vfs.open(ADMIN_ACCESS, '/etc/former-users.yaml', { mode: 'w' });
  await file.write(new TextEncoder().encode(`'3100':\n  username: anna\n  person: ${anna}\n`));
  await file.close();
  return { anna, bo, cecilia };
};

const REFERRERS = [
  `${PEOPLE_ROOT}/Bo_Berg/partners/anna-berg`,
  `${PEOPLE_ROOT}/cecilia-berg/parents/anna-berg`,
  '/camera/owners/anna-berg',
  '/photo/people/anna-berg',
  '/photo/photographer',
];

Deno.test('renaming a person takes everything that refers to them along', async () => {
  const { vfs, dispose } = await createTestVfs();
  try {
    const { anna, bo, cecilia } = await setupFamily(vfs);
    const { id } = await vfs.get(ADMIN_ACCESS, anna);

    const renamed = await renameNode(vfs, ADMIN_ACCESS, 'person', anna, 'Anna_Berg');

    const to = `${PEOPLE_ROOT}/Anna_Berg`;
    assertEquals(renamed, { id, name: 'Anna Berg', from: anna, to, links: 5, linksRenamed: 4, kept: 1 });
    assertEquals((await vfs.get(ADMIN_ACCESS, to)).id, id);
    assertEquals(await vfs.exists(ADMIN_ACCESS, anna, { follow: false }), false);
    assertEquals(await vfs.findLinksUnder(ADMIN_ACCESS, [anna]), []);
    assertEquals(
      (await vfs.findLinks(ADMIN_ACCESS, to)).map((link) => link.absPath).sort(),
      REFERRERS.map((path) => path.replace('anna-berg', 'Anna_Berg')).sort(),
    );
    assertEquals((await readFormerUsers(vfs)).get(3100)?.personPath, to);

    // Each relation is still a pair whose halves name each other.
    for (const [person, dir] of [[to, 'children'], [to, 'partners'], [to, 'cameras'], [bo, 'partners'], [cecilia, 'parents']]) {
      const [entry] = await readRelationDir(vfs, ADMIN_ACCESS, person, dir);
      const half = await vfs.get<RelationAttrs>(ADMIN_ACCESS, entry.linkPath, { follow: false });
      const peer = await vfs.get<RelationAttrs>(ADMIN_ACCESS, half.attrs.relation!.peerLink, { follow: false });
      assertEquals(peer.attrs.relation?.peerLink, entry.linkPath);
    }
  } finally {
    await dispose();
  }
});

Deno.test('a dry run says what a rename changes, and changes nothing', async () => {
  const { vfs, dispose } = await createTestVfs();
  try {
    const { anna } = await setupFamily(vfs);

    const dry = await renameNode(vfs, ADMIN_ACCESS, 'person', anna, 'Anna_Berg', { dryRun: true, listLinks: true });

    assertEquals(dry.linkList!.map((link) => link.path).sort(), REFERRERS);
    assertEquals(dry.linkList!.find((link) => link.path === '/photo/people/anna-berg')?.to, '/photo/people/Anna_Berg');
    assertEquals(dry.linkList!.find((link) => link.path === '/photo/photographer')?.to, undefined);
    assertEquals((await vfs.findLinks(ADMIN_ACCESS, anna)).map((link) => link.absPath).sort(), REFERRERS);
    assertEquals((await readFormerUsers(vfs)).get(3100)?.personPath, anna);

    const { linkList: _, ...counts } = dry;
    assertEquals(await renameNode(vfs, ADMIN_ACCESS, 'person', anna, 'Anna_Berg'), counts);
  } finally {
    await dispose();
  }
});

Deno.test('a rename that cannot write what keeps the path leaves everything as it was', async () => {
  const { vfs, dispose } = await createTestVfs();
  try {
    const { anna } = await setupFamily(vfs);
    const file = await vfs.open(ADMIN_ACCESS, '/etc/former-users.yaml', { mode: 'w' });
    await file.write(new TextEncoder().encode('not a mapping'));
    await file.close();

    await assertRejects(() => renameNode(vfs, ADMIN_ACCESS, 'person', anna, 'Anna_Berg'), Error, 'not a mapping');

    assertEquals(await vfs.exists(ADMIN_ACCESS, `${PEOPLE_ROOT}/Anna_Berg`), false);
    assertEquals((await vfs.findLinks(ADMIN_ACCESS, anna)).map((link) => link.absPath).sort(), REFERRERS);
  } finally {
    await dispose();
  }
});

Deno.test('a rename refuses a taken slug, a person who has no name yet, and a node of another kind', async () => {
  const { vfs, dispose } = await createTestVfs();
  try {
    const { anna } = await setupFamily(vfs);
    await assertRejects(() => renameNode(vfs, ADMIN_ACCESS, 'person', anna, 'Bo_Berg'), Error, 'taken');
    const unknown = await createUnnamedPerson(vfs, ADMIN_ACCESS, { createdBy: 'assign-faces' });
    await assertRejects(() => renameNode(vfs, ADMIN_ACCESS, 'person', unknown.path, 'Bea'), Error, 'not directly under');
    await assertRejects(() => renameNode(vfs, ADMIN_ACCESS, 'camera', anna, 'Anna_Berg'), Error, 'not a camera');
  } finally {
    await dispose();
  }
});

Deno.test('unstyled finds the slugs that are not Capital_Underscore; slugFor follows the name', async () => {
  const { vfs, dispose } = await createTestVfs();
  try {
    await setupFamily(vfs);
    await makePerson(vfs, 'Anna_Berg', 'Anna Berg');
    await createUnnamedPerson(vfs, ADMIN_ACCESS, { createdBy: 'assign-faces' });

    assertEquals((await unstyled(vfs, ADMIN_ACCESS, 'person')).sort((a, b) => a.path < b.path ? -1 : 1), [
      { path: `${PEOPLE_ROOT}/anna-berg`, slug: 'Anna_Berg-2' },
      { path: `${PEOPLE_ROOT}/cecilia-berg`, slug: 'Cecilia_Berg' },
    ]);

    await makePerson(vfs, 'Dan_Ek', 'Dan Lind');
    await makePerson(vfs, 'Eva_Ek-2', 'Eva Ek');
    assertEquals(await slugFor(vfs, ADMIN_ACCESS, 'person', `${PEOPLE_ROOT}/Dan_Ek`), 'Dan_Lind');
    assertEquals(await slugFor(vfs, ADMIN_ACCESS, 'person', `${PEOPLE_ROOT}/Dan_Ek`, 'dan ek-lind'), 'Dan_Ek-Lind');
    assertEquals(await slugFor(vfs, ADMIN_ACCESS, 'person', `${PEOPLE_ROOT}/Eva_Ek-2`), 'Eva_Ek-2');
    assertEquals(await slugFor(vfs, ADMIN_ACCESS, 'person', `${PEOPLE_ROOT}/anna-berg`), 'Anna_Berg-2');
  } finally {
    await dispose();
  }
});

Deno.test('renaming a camera gives its photos its new path', async () => {
  const { vfs, dispose } = await createTestVfs();
  try {
    const camera = `${CAMERAS_ROOT}/canon-eos-5d`, other = `${CAMERAS_ROOT}/canon-eos-5d-2`;
    await make(vfs, 'camera', camera, { name: 'Canon EOS 5D' });
    await make(vfs, 'camera', other, { name: 'Canon EOS 5D' });
    for (const n of [1, 2]) await make(vfs, 'file', `/photos/${n}.jpg`, { cameraPath: camera, takenAt: '2020-01-01' });
    await make(vfs, 'file', '/photos/3.jpg', { cameraPath: other });
    await link(vfs, '/photos/1.jpg/camera', camera);

    assertEquals(await unstyled(vfs, ADMIN_ACCESS, 'camera'), [{ path: camera, slug: 'Canon_EOS_5D' }, { path: other, slug: 'Canon_EOS_5D-2' }]);
    const dry = await renameNode(vfs, ADMIN_ACCESS, 'camera', camera, 'Canon_EOS_5D', { dryRun: true });
    assertEquals([dry.links, dry.linksRenamed, dry.kept], [1, 0, 2]);
    assertEquals((await attrsOf(vfs, '/photos/1.jpg')).cameraPath, camera);

    assertEquals(await renameNode(vfs, ADMIN_ACCESS, 'camera', camera, 'Canon_EOS_5D'), dry);
    for (const n of [1, 2]) assertEquals(await attrsOf(vfs, `/photos/${n}.jpg`), { cameraPath: `${CAMERAS_ROOT}/Canon_EOS_5D`, takenAt: '2020-01-01' });
    assertEquals((await attrsOf(vfs, '/photos/3.jpg')).cameraPath, other);
    assertEquals(await targetOf(vfs, '/photos/1.jpg/camera'), `${CAMERAS_ROOT}/Canon_EOS_5D`);
  } finally {
    await dispose();
  }
});

Deno.test('renaming a location takes along the suggested albums and the trips that were there', async () => {
  const { vfs, dispose } = await createTestVfs();
  try {
    const place = `${LOCATIONS_ROOT}/exempelhamnen`, to = `${LOCATIONS_ROOT}/Exempelhamnen`, near = `${LOCATIONS_ROOT}/exempelhamnen-norra`;
    await make(vfs, 'location', place, { name: 'Exempelhamnen' });
    await make(vfs, 'location', near, { name: 'Exempelhamnen norra' });
    const suggested = '/home/anna/staging/albums/inbox/g1', trip = `${ALBUMS_ROOT}/Seglatsen`, track = '/dev/boat/position';
    await make(vfs, 'album', suggested, { name: 'Exempelhamnen', autoAlbum: { locationPath: place, pinned: true } });
    const stays = [{ start: 'a', kind: 'rest', location: place }, { start: 'b', kind: 'home', home: near, location: near }];
    await make(vfs, 'track', track);
    await make(vfs, 'file', `${track}/.trips`);
    await write(vfs, `${track}/.trips`, JSON.stringify({ trips: [{ id: '2025-06-01', albums: [trip] }], stays }));
    await make(vfs, 'album', trip, { name: 'Seglatsen', trip: { trackId: 't', stays } });

    assertEquals((await renameNode(vfs, ADMIN_ACCESS, 'location', place, 'Exempelhamnen', { dryRun: true })).kept, 3);
    assertEquals((await renameNode(vfs, ADMIN_ACCESS, 'location', place, 'Exempelhamnen')).kept, 3);

    const moved = [{ ...stays[0], location: to }, stays[1]];
    assertEquals((await attrsOf(vfs, suggested)).autoAlbum, { locationPath: to, pinned: true });
    assertEquals(JSON.parse(await read(vfs, `${track}/.trips`)), { trips: [{ id: '2025-06-01', albums: [trip] }], stays: moved });
    assertEquals((await attrsOf(vfs, trip)).trip, { trackId: 't', stays: moved });

    // An album a trip may be in is named by its path too.
    await renameNode(vfs, ADMIN_ACCESS, 'album', trip, 'Sommarseglatsen');
    assertEquals(JSON.parse(await read(vfs, `${track}/.trips`)).trips[0].albums, [`${ALBUMS_ROOT}/Sommarseglatsen`]);
  } finally {
    await dispose();
  }
});

Deno.test('renaming an album takes along the links to it and to its photos', async () => {
  const { vfs, dispose } = await createTestVfs();
  try {
    const album = `${ALBUMS_ROOT}/Sommar 2020`, to = `${ALBUMS_ROOT}/Sommar_2020`;
    await make(vfs, 'album', album, { name: 'Sommar 2020' });
    await make(vfs, 'file', `${album}/files/1.jpg`);
    await make(vfs, 'album', `${ALBUMS_ROOT}/Sommar 2020 b`, { name: 'Sommar 2020 b' });
    await link(vfs, `${album}/coverPhoto`, `${album}/files/1.jpg`);
    await link(vfs, `${ALBUMS_ROOT}/Sommar 2020 b/1.jpg`, `${album}/files/1.jpg`);
    await link(vfs, `${ALBUMS_ROOT}/Sommar 2020 b/previous`, album);

    const renamed = await renameNode(vfs, ADMIN_ACCESS, 'album', album, 'Sommar_2020');

    assertEquals([renamed.links, renamed.linksRenamed, renamed.kept], [3, 0, 0]);
    assertEquals(await targetOf(vfs, `${to}/coverPhoto`), `${to}/files/1.jpg`);
    assertEquals(await targetOf(vfs, `${ALBUMS_ROOT}/Sommar 2020 b/1.jpg`), `${to}/files/1.jpg`);
    assertEquals(await targetOf(vfs, `${ALBUMS_ROOT}/Sommar 2020 b/previous`), to);
  } finally {
    await dispose();
  }
});

Deno.test('who may change a node may rename it, whoever has the links to it; nobody else may', async () => {
  const { vfs, dispose } = await createTestVfs();
  try {
    const anna = { ...ADMIN_ACCESS, uid: 2001, gid: 2001, groups: [2001], admin: false, seesHidden: false };
    const bo = { ...anna, uid: 2002, gid: 2002, groups: [2002] };
    await mkdirs(vfs, ALBUMS_ROOT);
    await vfs.update(ADMIN_ACCESS, ALBUMS_ROOT, { props: { mode: 0o1777 } });
    await make(vfs, 'album', `${ALBUMS_ROOT}/Kalaset`, { name: 'Kalaset' }, { uid: 2001, gid: 2001, mode: 0o755 });
    await make(vfs, 'directory', '/home/bo', {}, { uid: 2002, gid: 2002, mode: 0o700 });
    await make(vfs, 'softlink', '/home/bo/Kalaset', {}, { uid: 2002, gid: 2002, mode: 0o777, softlink: `${ALBUMS_ROOT}/Kalaset` });

    await assertRejects(() => renameNode(vfs, bo, 'album', `${ALBUMS_ROOT}/Kalaset`, 'Festen'), Error, 'may not change it');
    // Links would lead nowhere. Anna is told of the one in a folder she may list alone: not of the one
    // in Bo's home, nor of the one in a folder she may only pass through.
    await make(vfs, 'directory', '/srv/passed', {}, { uid: 2002, gid: 2002, mode: 0o711 });
    await link(vfs, '/srv/passed/secret', `${ALBUMS_ROOT}/Kalaset`);
    await link(vfs, '/srv/shown/party', `${ALBUMS_ROOT}/Kalaset`);
    const renamed = await renameNode(vfs, anna, 'album', `${ALBUMS_ROOT}/Kalaset`, 'Festen', { listLinks: true });
    assertEquals([renamed.links, renamed.linkList], [3, [{ path: '/srv/shown/party' }]]);
    assertEquals(await targetOf(vfs, '/srv/passed/secret'), `${ALBUMS_ROOT}/Festen`);
    assertEquals(await targetOf(vfs, '/home/bo/Festen'), `${ALBUMS_ROOT}/Festen`);
    assertEquals((await vfs.get(ADMIN_ACCESS, '/home/bo/Festen', { follow: false })).props.uid, 2002);
  } finally {
    await dispose();
  }
});

Deno.test('followName moves a node whose name changed to the slug the name gives', async () => {
  const { vfs, dispose } = await createTestVfs();
  try {
    /** Name the node at `path` `name`, as a command that writes names does, and answer where it is then. */
    const rename = async (path: string, name: string) => {
      const before = await vfs.get(ADMIN_ACCESS, path);
      await vfs.update(ADMIN_ACCESS, path, { attrs: { name } });
      return await followName(vfs, ADMIN_ACCESS, path, before, name);
    };
    await make(vfs, 'album', `${ALBUMS_ROOT}/Sommaren`, { name: 'Sommaren' });
    await make(vfs, 'album', `${ALBUMS_ROOT}/Stugan`, { name: 'Stugan' });
    assertEquals(await rename(`${ALBUMS_ROOT}/Sommaren`, 'Sommaren i Exempelby'), `${ALBUMS_ROOT}/Sommaren_I_Exempelby`);
    // The slug the name gives is the one it has: another way of writing it, or a number after it.
    assertEquals(await rename(`${ALBUMS_ROOT}/Sommaren_I_Exempelby`, 'Sommaren i Exempelby!'), `${ALBUMS_ROOT}/Sommaren_I_Exempelby`);
    assertEquals(await rename(`${ALBUMS_ROOT}/Sommaren_I_Exempelby`, 'Stugan'), `${ALBUMS_ROOT}/Stugan-2`);
    assertEquals(await rename(`${ALBUMS_ROOT}/Stugan-2`, 'STUGAN'), `${ALBUMS_ROOT}/Stugan-2`);
    // A name that gives no slug, and a node that is not of the archive's own folder.
    assertEquals(await rename(`${ALBUMS_ROOT}/Stugan-2`, '???'), `${ALBUMS_ROOT}/Stugan-2`);
    await make(vfs, 'album', '/home/anna/staging/albums/inbox/g1', { name: 'Kalas' });
    assertEquals(await rename('/home/anna/staging/albums/inbox/g1', 'Fest'), '/home/anna/staging/albums/inbox/g1');
    await make(vfs, 'directory', `${ALBUMS_ROOT}/folder`, { name: 'Folder' });
    assertEquals(await rename(`${ALBUMS_ROOT}/folder`, 'Mapp'), `${ALBUMS_ROOT}/folder`);
    // A camera keeps the capitals of its model.
    await make(vfs, 'camera', `${CAMERAS_ROOT}/Kamera`, { name: 'Kamera' });
    assertEquals(await rename(`${CAMERAS_ROOT}/Kamera`, 'Canon EOS 5D mark II'), `${CAMERAS_ROOT}/Canon_EOS_5D_Mark_II`);
  } finally {
    await dispose();
  }
});

Deno.test('freePathFor names a new node after its name, numbered past one that is there', async () => {
  const { vfs, dispose } = await createTestVfs();
  try {
    await make(vfs, 'album', `${ALBUMS_ROOT}/Jul_2019`, { name: 'Jul 2019' });
    assertEquals(await freePathFor(vfs, ADMIN_ACCESS, 'album', 'Jul 2020', 'Album'), `${ALBUMS_ROOT}/Jul_2020`);
    assertEquals(await freePathFor(vfs, ADMIN_ACCESS, 'album', 'jul 2019', 'Album'), `${ALBUMS_ROOT}/Jul_2019-2`);
    assertEquals(await freePathFor(vfs, ADMIN_ACCESS, 'album', '…', 'Album'), `${ALBUMS_ROOT}/Album`);
  } finally {
    await dispose();
  }
});
