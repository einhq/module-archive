/**
 * Unit tests for the person lifecycle lib: unnamed people, naming, renaming.
 * Fast tier — an in-memory VFS, no harness, no models.
 */

import { assertEquals, assertRejects } from '@std/assert';
import { readFormerUsers } from '@ein/client';
import { ADMIN_ACCESS } from '@ein/testing';
import { createTestVfs } from '@ein/testing';
import type { NodeVFS } from '@ein/testing';
import { createRelationPair, readRelationDir, type RelationAttrs } from '../../lib/people/genealogy.ts';
import {
  createUnnamedPerson,
  faceCropSize,
  isUnnamed,
  namePerson,
  PEOPLE_ROOT,
  type PersonNodeAttrs,
  renamePerson,
  slugFor,
  uniqueSlug,
  UNKNOWN_ROOT,
  unstyledPeople,
} from '../../lib/people/person.ts';

const setupPeople = async (vfs: NodeVFS) => {
  const props = { uid: 1000, gid: 1000, mode: 0o775 };
  let parent = '/';
  for (const segment of PEOPLE_ROOT.split('/').filter(Boolean)) {
    await vfs.create(ADMIN_ACCESS, 'directory', parent, segment, { props });
    parent = parent === '/' ? `/${segment}` : `${parent}/${segment}`;
  }
};

Deno.test('uniqueSlug suffixes around collisions', async () => {
  const { vfs, dispose } = await createTestVfs();
  try {
    await setupPeople(vfs);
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

Deno.test(`createUnnamedPerson makes a real person under ${PEOPLE_ROOT}/unknown`, async () => {
  const { vfs, dispose } = await createTestVfs();
  try {
    await setupPeople(vfs);
    const created = await createUnnamedPerson(vfs, ADMIN_ACCESS, {
      createdBy: 'assign-faces',
      representativeFaceId: 'FACE1',
    });

    assertEquals(created.path.startsWith(`${UNKNOWN_ROOT}/`), true);

    const node = await vfs.get<PersonNodeAttrs>(ADMIN_ACCESS, created.path);
    assertEquals(node.type, 'person');
    assertEquals(isUnnamed(node.attrs), true);
    assertEquals(node.attrs.origin, 'face');
    assertEquals(node.attrs.createdBy, 'assign-faces');
    assertEquals(node.attrs.representativeFaceId, 'FACE1');
    // A blank name would render as an empty row.
    assertEquals(node.attrs.name.length > 0, true);
    assertEquals(node.attrs.name, created.name);

    // Shape-identical to a person-create person.
    assertEquals((await vfs.get(ADMIN_ACCESS, `${created.path}/events`)).type, 'directory');
  } finally {
    await dispose();
  }
});

Deno.test(`unnamed people are invisible to a listing of ${PEOPLE_ROOT}`, async () => {
  const { vfs, dispose } = await createTestVfs();
  try {
    await setupPeople(vfs);
    await vfs.create(ADMIN_ACCESS, 'person', PEOPLE_ROOT, 'anna', {
      props: { uid: 1000, gid: 1000, mode: 0o775 },
      attrs: { name: 'Anna' },
    });
    await createUnnamedPerson(vfs, ADMIN_ACCESS, { createdBy: 'assign-faces' });
    await createUnnamedPerson(vfs, ADMIN_ACCESS, { createdBy: 'assign-faces' });

    // Listing people reads the direct children of type person.
    const listed = (await vfs.children(ADMIN_ACCESS, PEOPLE_ROOT))
      .filter((c) => c.node.type === 'person')
      .map((c) => c.name);
    assertEquals(listed, ['anna']);
  } finally {
    await dispose();
  }
});

Deno.test('two unnamed people created in the same tick get distinct paths', async () => {
  const { vfs, dispose } = await createTestVfs();
  try {
    await setupPeople(vfs);
    const made = await Promise.all(
      Array.from({ length: 5 }, () => createUnnamedPerson(vfs, ADMIN_ACCESS, { createdBy: 'assign-faces' })),
    );
    assertEquals(new Set(made.map((m) => m.path)).size, 5);
    assertEquals(new Set(made.map((m) => m.id)).size, 5);
  } finally {
    await dispose();
  }
});

Deno.test('namePerson moves the person and keeps the node id', async () => {
  const { vfs, dispose } = await createTestVfs();
  try {
    await setupPeople(vfs);
    const created = await createUnnamedPerson(vfs, ADMIN_ACCESS, {
      createdBy: 'cluster-faces',
      representativeFaceId: 'FACE1',
    });

    const named = await namePerson(vfs, ADMIN_ACCESS, created.path, { name: 'Åsa Öberg', gender: 'female' });

    assertEquals(named.path, `${PEOPLE_ROOT}/Asa_Oberg`);
    // The id is the whole point: every recognized face refers to its person by id.
    assertEquals(named.id, created.id);
    assertEquals((await vfs.resolveId(ADMIN_ACCESS, created.id))[0].vfsAbsPath, named.path);
    assertEquals(await vfs.exists(ADMIN_ACCESS, created.path), false);

    const node = await vfs.get<PersonNodeAttrs>(ADMIN_ACCESS, named.path);
    assertEquals(node.attrs.name, 'Åsa Öberg');
    assertEquals(node.attrs.gender, 'female');
    // Every trace of auto-creation is gone, not merely falsified.
    for (const key of ['unnamed', 'origin', 'createdBy', 'representativeFaceId', 'createdAt']) {
      assertEquals(Object.hasOwn(node.attrs, key), false, `${key} should be removed`);
    }
    assertEquals(isUnnamed(node.attrs), false);
    // The events dir came along with the move.
    assertEquals((await vfs.get(ADMIN_ACCESS, `${named.path}/events`)).type, 'directory');
  } finally {
    await dispose();
  }
});

Deno.test('namePerson suffixes onto an existing slug instead of colliding', async () => {
  const { vfs, dispose } = await createTestVfs();
  try {
    await setupPeople(vfs);
    await vfs.create(ADMIN_ACCESS, 'person', PEOPLE_ROOT, 'Anna_Andersson', {
      props: { uid: 1000, gid: 1000, mode: 0o775 },
      attrs: { name: 'Anna Andersson' },
    });
    const created = await createUnnamedPerson(vfs, ADMIN_ACCESS, { createdBy: 'assign-faces' });

    const named = await namePerson(vfs, ADMIN_ACCESS, created.path, { name: 'Anna Andersson' });
    assertEquals(named.path, `${PEOPLE_ROOT}/Anna_Andersson-2`);
  } finally {
    await dispose();
  }
});

Deno.test('namePerson writes an explicit slug in the style, and refuses a taken one', async () => {
  const { vfs, dispose } = await createTestVfs();
  try {
    await setupPeople(vfs);
    const created = await createUnnamedPerson(vfs, ADMIN_ACCESS, { createdBy: 'assign-faces' });
    const named = await namePerson(vfs, ADMIN_ACCESS, created.path, { name: 'Anna' }, 'the boss');
    assertEquals(named.path, `${PEOPLE_ROOT}/The_Boss`);

    const other = await createUnnamedPerson(vfs, ADMIN_ACCESS, { createdBy: 'assign-faces' });
    await assertRejects(() => namePerson(vfs, ADMIN_ACCESS, other.path, { name: 'Bea' }, 'The_Boss'), Error, 'taken');
    // Left as it was, name and all.
    assertEquals(isUnnamed((await vfs.get<PersonNodeAttrs>(ADMIN_ACCESS, other.path)).attrs), true);
  } finally {
    await dispose();
  }
});

Deno.test('namePerson refuses an already-named person', async () => {
  const { vfs, dispose } = await createTestVfs();
  try {
    await setupPeople(vfs);
    await vfs.create(ADMIN_ACCESS, 'person', PEOPLE_ROOT, 'anna', {
      props: { uid: 1000, gid: 1000, mode: 0o775 },
      attrs: { name: 'Anna' },
    });

    await assertRejects(
      () => namePerson(vfs, ADMIN_ACCESS, `${PEOPLE_ROOT}/anna`, { name: 'Anna Andersson' }),
      Error,
      'only unnamed people',
    );
    assertEquals(await vfs.exists(ADMIN_ACCESS, `${PEOPLE_ROOT}/anna`), true);
  } finally {
    await dispose();
  }
});

Deno.test('namePerson rejects a name that yields no slug', async () => {
  const { vfs, dispose } = await createTestVfs();
  try {
    await setupPeople(vfs);
    const created = await createUnnamedPerson(vfs, ADMIN_ACCESS, { createdBy: 'assign-faces' });
    await assertRejects(() => namePerson(vfs, ADMIN_ACCESS, created.path, { name: '???' }), Error, 'slug');
    // Left untouched, still unnamed and still where it was.
    assertEquals(isUnnamed((await vfs.get<PersonNodeAttrs>(ADMIN_ACCESS, created.path)).attrs), true);
  } finally {
    await dispose();
  }
});

Deno.test('faceCropSize: the padded box in the display frame, fitted inside the crop bound', () => {
  // 100 px face, padded 30% each side -> 160 px, under the bound, kept as is.
  assertEquals(faceCropSize({ x: 0.4, y: 0.4, width: 0.1, height: 0.1 }, { width: 1000, height: 1000 }), { width: 160, height: 160 });
  // 400x600 face -> 640x960 padded -> fitted to 384 on the long side.
  assertEquals(faceCropSize({ x: 0.3, y: 0.2, width: 0.2, height: 0.3 }, { width: 2000, height: 2000 }), { width: 256, height: 384 });
  // A quarter turn swaps the frame the box is a fraction of.
  assertEquals(faceCropSize({ x: 0.4, y: 0.4, width: 0.1, height: 0.1 }, { width: 2000, height: 1000, angle: 90 }), { width: 160, height: 320 });
  // Padding stops at the edge of the frame.
  assertEquals(faceCropSize({ x: 0.9, y: 0.9, width: 0.1, height: 0.1 }, { width: 1000, height: 1000 }), { width: 130, height: 130 });
  assertEquals(faceCropSize({ x: 0, y: 0, width: 0.1, height: 0.1 }, {}), undefined);
});

const makePerson = async (vfs: NodeVFS, slug: string, name: string) => {
  await vfs.create(ADMIN_ACCESS, 'person', PEOPLE_ROOT, slug, { props: { uid: 1000, gid: 1000, mode: 0o775 }, attrs: { name } });
  return `${PEOPLE_ROOT}/${slug}`;
};

/** Anna, her child, partner, home and camera, a photo she is in and took, and an account that was hers. */
const setupFamily = async (vfs: NodeVFS) => {
  await setupPeople(vfs);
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

Deno.test('renamePerson takes everything that refers to the person along', async () => {
  const { vfs, dispose } = await createTestVfs();
  try {
    const { anna, bo, cecilia } = await setupFamily(vfs);
    const { id } = await vfs.get(ADMIN_ACCESS, anna);

    const renamed = await renamePerson(vfs, ADMIN_ACCESS, anna, 'Anna_Berg');

    const to = `${PEOPLE_ROOT}/Anna_Berg`;
    assertEquals(renamed, { id, name: 'Anna Berg', from: anna, to, links: 5, linksRenamed: 4, formerUsers: 1 });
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

Deno.test('renamePerson --dry-run says what a rename changes, and changes nothing', async () => {
  const { vfs, dispose } = await createTestVfs();
  try {
    const { anna } = await setupFamily(vfs);

    const dry = await renamePerson(vfs, ADMIN_ACCESS, anna, 'Anna_Berg', { dryRun: true, listLinks: true });

    assertEquals(dry.linkList!.map((link) => link.path).sort(), REFERRERS);
    assertEquals(dry.linkList!.find((link) => link.path === '/photo/people/anna-berg')?.to, '/photo/people/Anna_Berg');
    assertEquals(dry.linkList!.find((link) => link.path === '/photo/photographer')?.to, undefined);
    assertEquals((await vfs.findLinks(ADMIN_ACCESS, anna)).map((link) => link.absPath).sort(), REFERRERS);
    assertEquals((await readFormerUsers(vfs)).get(3100)?.personPath, anna);

    const { linkList: _, ...counts } = dry;
    assertEquals(await renamePerson(vfs, ADMIN_ACCESS, anna, 'Anna_Berg'), counts);
  } finally {
    await dispose();
  }
});

Deno.test('renamePerson undoes the move when the former users cannot be written', async () => {
  const { vfs, dispose } = await createTestVfs();
  try {
    const { anna } = await setupFamily(vfs);
    const file = await vfs.open(ADMIN_ACCESS, '/etc/former-users.yaml', { mode: 'w' });
    await file.write(new TextEncoder().encode('not a mapping'));
    await file.close();

    await assertRejects(() => renamePerson(vfs, ADMIN_ACCESS, anna, 'Anna_Berg'), Error, 'not a mapping');

    assertEquals(await vfs.exists(ADMIN_ACCESS, `${PEOPLE_ROOT}/Anna_Berg`), false);
    assertEquals((await vfs.findLinks(ADMIN_ACCESS, anna)).map((link) => link.absPath).sort(), REFERRERS);
  } finally {
    await dispose();
  }
});

Deno.test('renamePerson refuses a taken slug, and a person who has no name yet', async () => {
  const { vfs, dispose } = await createTestVfs();
  try {
    const { anna } = await setupFamily(vfs);
    await assertRejects(() => renamePerson(vfs, ADMIN_ACCESS, anna, 'Bo_Berg'), Error, 'taken');
    const unknown = await createUnnamedPerson(vfs, ADMIN_ACCESS, { createdBy: 'assign-faces' });
    await assertRejects(() => renamePerson(vfs, ADMIN_ACCESS, unknown.path, 'Bea'), Error, 'not a named person');
  } finally {
    await dispose();
  }
});

Deno.test('unstyledPeople finds the slugs that are not Capital_Underscore; slugFor follows the name', async () => {
  const { vfs, dispose } = await createTestVfs();
  try {
    await setupFamily(vfs);
    await makePerson(vfs, 'Anna_Berg', 'Anna Berg');
    await createUnnamedPerson(vfs, ADMIN_ACCESS, { createdBy: 'assign-faces' });

    assertEquals((await unstyledPeople(vfs, ADMIN_ACCESS)).sort((a, b) => a.path < b.path ? -1 : 1), [
      { path: `${PEOPLE_ROOT}/anna-berg`, slug: 'Anna_Berg-2' },
      { path: `${PEOPLE_ROOT}/cecilia-berg`, slug: 'Cecilia_Berg' },
    ]);

    await makePerson(vfs, 'Dan_Ek', 'Dan Lind');
    await makePerson(vfs, 'Eva_Ek-2', 'Eva Ek');
    assertEquals(await slugFor(vfs, ADMIN_ACCESS, `${PEOPLE_ROOT}/Dan_Ek`), 'Dan_Lind');
    assertEquals(await slugFor(vfs, ADMIN_ACCESS, `${PEOPLE_ROOT}/Dan_Ek`, 'dan ek-lind'), 'Dan_Ek-Lind');
    assertEquals(await slugFor(vfs, ADMIN_ACCESS, `${PEOPLE_ROOT}/Eva_Ek-2`), 'Eva_Ek-2');
    assertEquals(await slugFor(vfs, ADMIN_ACCESS, `${PEOPLE_ROOT}/anna-berg`), 'Anna_Berg-2');
  } finally {
    await dispose();
  }
});
