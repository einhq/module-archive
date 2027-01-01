/**
 * `cover-repair`: a cover that names a picture directly in an album, where nothing is, is pointed at
 * the picture in the album's `files/`, and removed when there is none. Every other cover stays, and so
 * does one whose picture may come back: from a trash, or with a mount that is away.
 */

import { ALBUMS_ROOT, LOCATIONS_ROOT } from '@archive/paths';
import type { CoverRepairAnswer } from '@archive/media/api';
import { assertEquals } from '@std/assert';
import { ADMIN_ACCESS, createTestContext, testCommands } from '@ein/testing';
import type { TrashPutResult } from '@ein/api';
import { isHiddenMode } from '@ein/client';

const testCtx = createTestContext({ modules: ['archive'] });

Deno.test({ name: 'cover-repair', sanitizeResources: false, sanitizeOps: false }, async (t) => {
  const { vfs } = await testCtx.setup();
  const client = await testCtx.server.createShellClient();
  const cmd = testCommands(client);

  const cover = (owner: string, softlink: string, attrs = {}) =>
    vfs.create(ADMIN_ACCESS, 'softlink', owner, 'coverPhoto', { props: { uid: 1234, gid: 1235, mode: 0o777, softlink }, attrs });
  const linkOf = async (owner: string) => {
    const path = `${owner}/coverPhoto`;
    return await vfs.exists(ADMIN_ACCESS, path, { follow: false }) ? await vfs.get(ADMIN_ACCESS, path, { follow: false }) : undefined;
  };
  const targetOf = async (owner: string) => (await linkOf(owner))?.props.softlink;
  const mkalbum = async (name: string, files: string[]) => {
    const album = `${ALBUMS_ROOT}/${name}`;
    await vfs.create(ADMIN_ACCESS, 'album', ALBUMS_ROOT, name, { props: { mode: 0o755 }, attrs: { name } });
    await cmd.shouldSucceed(`mkdir ${album}/files`);
    for (const file of files) await cmd.shouldSucceed(`echo x > ${album}/${file}`);
    return album;
  };
  const repair = (flags: string) => client.execJson<CoverRepairAnswer>(`cover-repair -v ${flags}`);

  const shore = await mkalbum('Shore', ['files/a.jpg', 'files/hidden.jpg', 'direct.jpg']);
  await cmd.shouldSucceed(`access-set ${shore}/files/hidden.jpg --hide`);
  const wedding = await mkalbum('Wedding', ['files/b.jpg']);
  const empty = await mkalbum('Empty', []);
  const good = await mkalbum('Good', ['files/c.jpg']);
  const direct = await mkalbum('Direct', []);
  const away = await mkalbum('Away', []);
  const secret = await mkalbum('Secret', []);
  // One with no `files/`, whose picture lay in it and was deleted.
  const bare = await mkalbum('Bare', []);
  await cmd.shouldSucceed(`rmdir ${bare}/files`);
  const linked = await mkalbum('Linked', []);
  await cmd.shouldSucceed(`ln -s ${wedding}/files/b.jpg ${linked}/files/e.jpg`);
  const cabin = `${LOCATIONS_ROOT}/Cabin`;
  await vfs.create(ADMIN_ACCESS, 'location', LOCATIONS_ROOT, 'Cabin', { props: { mode: 0o755 }, attrs: { name: 'Cabin' } });

  await cover(cabin, `${shore}/a.jpg`, { autoCover: true });
  await cover(wedding, `${shore}/a.jpg`);
  await cover(empty, `${empty}/gone.jpg`);
  await cover(good, `${good}/files/c.jpg`);
  await cover(direct, `${shore}/direct.jpg`);
  await cover(away, `${ALBUMS_ROOT}/Elsewhere/a.jpg`);
  await cover(secret, `${shore}/hidden.jpg`);
  await cover(bare, `${bare}/gone.jpg`);
  await cover(linked, `${linked}/e.jpg`);
  // A dangling cover into files/, and a link of another name, are not this repair's.
  await cover(shore, `${shore}/files/lost.jpg`);
  await cmd.shouldSucceed(`ln -s ${shore}/a.jpg ${good}/member.jpg`);

  const changed = [
    { path: `${bare}/coverPhoto`, from: `${bare}/gone.jpg`, to: null },
    { path: `${empty}/coverPhoto`, from: `${empty}/gone.jpg`, to: null },
    { path: `${linked}/coverPhoto`, from: `${linked}/e.jpg`, to: `${linked}/files/e.jpg` },
    { path: `${secret}/coverPhoto`, from: `${shore}/hidden.jpg`, to: `${shore}/files/hidden.jpg` },
    { path: `${wedding}/coverPhoto`, from: `${shore}/a.jpg`, to: `${shore}/files/a.jpg` },
    { path: `${cabin}/coverPhoto`, from: `${shore}/a.jpg`, to: `${shore}/files/a.jpg` },
  ];

  await t.step('says what it would do, and writes nothing', async () => {
    const dry = await repair('');
    assertEquals([dry.checked, dry.repointed, dry.removed, dry.failed, dry.complete, dry.applied], [10, 4, 2, 0, true, false]);
    assertEquals(dry.covers?.toSorted((a, b) => a.path < b.path ? -1 : 1), changed);
    assertEquals([await targetOf(cabin), await targetOf(empty)], [`${shore}/a.jpg`, `${empty}/gone.jpg`]);
  });

  await t.step('points covers at the picture in files/, and removes those without one', async () => {
    const done = await repair('--apply');
    assertEquals([done.repointed, done.removed, done.failed, done.applied], [4, 2, 0, true]);
    assertEquals([await targetOf(cabin), await targetOf(wedding)], [`${shore}/files/a.jpg`, `${shore}/files/a.jpg`]);
    assertEquals([await targetOf(empty), await targetOf(bare)], [undefined, undefined]);
    const link = (await linkOf(cabin))!;
    assertEquals([link.props.uid, link.props.gid, link.attrs], [1234, 1235, { autoCover: true }]);
  });

  await t.step('a cover pointed at a hidden picture is as hidden as the picture', async () => {
    assertEquals([isHiddenMode((await linkOf(secret))!.props.mode), isHiddenMode((await linkOf(cabin))!.props.mode)], [true, false]);
  });

  await t.step('leaves the covers that work, those into an album that is not there, and other links', async () => {
    assertEquals(
      [await targetOf(good), await targetOf(direct), await targetOf(away), await targetOf(shore)],
      [`${good}/files/c.jpg`, `${shore}/direct.jpg`, `${ALBUMS_ROOT}/Elsewhere/a.jpg`, `${shore}/files/lost.jpg`],
    );
    assertEquals((await vfs.get(ADMIN_ACCESS, `${good}/member.jpg`, { follow: false })).props.softlink, `${shore}/a.jpg`);
    const again = await repair('--apply');
    assertEquals([again.repointed, again.removed, again.covers], [0, 0, []]);
  });

  await t.step('leaves a cover whose picture is in a trash, and mends it once the picture is back', async () => {
    const owner = async (name: string, softlink: string) => {
      const path = `${LOCATIONS_ROOT}/${name}`;
      await vfs.create(ADMIN_ACCESS, 'location', LOCATIONS_ROOT, name, { props: { mode: 0o755 }, attrs: { name } });
      await cover(path, softlink);
      return path;
    };
    const old = await mkalbum('Old', ['files/o.jpg', 'files/p.jpg', 'p.jpg', 'q.jpg', 'r.jpg']);
    const lost = await mkalbum('Lost', ['files/l.jpg']);
    await cmd.shouldSucceed(`ln -s ${old}/files/o.jpg ${old}/member.jpg`);
    const trash = async (...paths: string[]) => (await client.execJson<TrashPutResult>(`trash put ${paths.join(' ')}`)).entries.map((entry) => entry.id);

    // A picture directly in the album, with another of its name in `files/`; one trashed with others; one behind a member link.
    const same = await owner('Same', `${old}/p.jpg`);
    const batched = await owner('Batched', `${old}/q.jpg`);
    const member = await owner('Member', `${old}/member.jpg`);
    const inFiles = await owner('In_Files', `${old}/o.jpg`);
    const inAlbum = await owner('In_Album', `${lost}/l.jpg`);
    const ids = [...await trash(`${old}/p.jpg`), ...await trash(`${old}/files/o.jpg`), ...await trash(lost)];
    const { batch } = await client.execJson<TrashPutResult>(`trash put ${old}/q.jpg ${old}/r.jpg --batch`);

    const before = [`${old}/p.jpg`, `${old}/q.jpg`, `${old}/member.jpg`, `${old}/o.jpg`, `${lost}/l.jpg`];
    const owners = [same, batched, member, inFiles, inAlbum];
    const targets = () => Promise.all(owners.map(targetOf));
    assertEquals([(await repair('--apply')).covers, await targets()], [[], before]);

    for (const id of [...ids, batch]) await cmd.shouldSucceed(`trash restore ${id}`);
    assertEquals((await repair('--apply')).repointed, 2);
    assertEquals(await targets(), [`${old}/p.jpg`, `${old}/q.jpg`, `${old}/member.jpg`, `${old}/files/o.jpg`, `${lost}/files/l.jpg`]);
  });

  await t.step('leaves a cover whose files/ is on a mount that is away', async () => {
    const host = await Deno.makeTempDir({ prefix: 'cover-repair-' });
    const album = await mkalbum('Mounted', []);
    await cover(album, `${album}/m.jpg`);
    await Deno.writeTextFile(`${host}/m.jpg`, 'x');
    await cmd.shouldSucceed(`mount ${album}/files filesystem filesPath=${host}`);
    assertEquals((await repair('')).covers, [{ path: `${album}/coverPhoto`, from: `${album}/m.jpg`, to: `${album}/files/m.jpg` }]);
    await Deno.remove(host, { recursive: true });
    const away = await repair('--apply');
    assertEquals([away.covers, away.failed, await targetOf(album)], [[], 0, `${album}/m.jpg`]);
  });

  await t.step('follows an album and a files/ that are links to where they are', async () => {
    const real = await mkalbum('Real', ['files/i.jpg', 'p.jpg']);
    const alias = `${ALBUMS_ROOT}/Alias`;
    await cmd.shouldSucceed(`ln -s ${real} ${alias}`);
    const shelf = await mkalbum('Shelf', []);
    await cmd.shouldSucceed(`rmdir ${shelf}/files && ln -s ${real}/files ${shelf}/files`);
    const works = await mkalbum('Works', []);
    const byAlias = await mkalbum('By_Alias', []);
    await cover(works, `${alias}/p.jpg`);
    await cover(byAlias, `${alias}/i.jpg`);
    await cover(shelf, `${shelf}/i.jpg`);
    const done = await repair('--apply');
    assertEquals([done.repointed, done.removed], [2, 0]);
    assertEquals([await targetOf(works), await targetOf(byAlias), await targetOf(shelf)], [`${alias}/p.jpg`, `${alias}/files/i.jpg`, `${shelf}/files/i.jpg`]);
  });

  await t.step('leaves a cover whose files/ is in a trash', async () => {
    const album = await mkalbum('Emptied', ['files/t.jpg']);
    await cover(album, `${album}/t.jpg`);
    const { entries } = await client.execJson<TrashPutResult>(`trash put ${album}/files`);
    assertEquals([(await repair('--apply')).covers, await targetOf(album)], [[], `${album}/t.jpg`]);
    await cmd.shouldSucceed(`trash restore ${entries[0].id}`);
    assertEquals([(await repair('--apply')).repointed, await targetOf(album)], [1, `${album}/files/t.jpg`]);
  });
});
