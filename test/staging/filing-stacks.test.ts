/**
 * What a person chose about a group's photo stacks (one made by hand, a chosen front, a photo kept
 * separate) comes along when its photos are filed into a library album, and back with undo.
 */
import { ALBUMS_ROOT } from '@archive/paths';
import { MEDIA_STACKS_ATTR, parseAlbumMediaStacks } from '@archive/media/media-stacks';
import type { AlbumAddResult } from '@archive/media/api';
import type { StagingPromoteResult, StagingUndoResult } from '@archive/staging/api';
import { MODE_HIDDEN } from '@ein/client';
import { ADMIN_ACCESS, createTestContext, type ShellClient, testCommands } from '@ein/testing';
import { assert, assertEquals } from '@std/assert';
import { makeGroup, stagePhotos } from './decisions-fixture.ts';

const testCtx = createTestContext({ modules: ['archive'] });

const BATCH = '/home/admin/staging/files/inbox/upload-2019-06-14';
const GROUPS = '/home/admin/staging/albums/inbox';

Deno.test({ name: 'stacks a person made follow a filing into the library', sanitizeResources: false, sanitizeOps: false }, async (t) => {
  const { vfs } = await testCtx.setup();
  const clients: ShellClient[] = [];
  try {
    const client = await testCtx.server.createShellClient();
    clients.push(client);
    const cmd = testCommands(client);
    await cmd.shouldSucceed('group-exists users || group-create users --gid 1002');
    await cmd.shouldSucceed('staging init --user admin');
    await cmd.shouldSucceed(`mkdir -p ${ALBUMS_ROOT} ${BATCH}`);
    const home = await vfs.get(ADMIN_ACCESS, '/home/admin');
    const owner = { uid: home.props.uid, gid: home.props.gid };

    /** The photos made here by id: their names, which filing keeps. */
    const names = new Map<string, string>();
    /** The manifest of the album at `path` by its photos' names. */
    const manifestOf = async (path: string) => {
      const stacks = parseAlbumMediaStacks((await vfs.get<Record<string, unknown>>(ADMIN_ACCESS, path)).attrs[MEDIA_STACKS_ATTR]);
      return {
        stacks: (stacks?.groups ?? []).map((group) => [names.get(group.frontId), ...group.memberIds.map((id) => names.get(id))].join(' ')),
        apart: (stacks?.excludedIds ?? []).map((id) => names.get(id)),
      };
    };
    /** `manifestOf` once the album's pipeline has refreshed it. */
    const refreshed = async (path: string) => {
      await cmd.shouldSucceed(`album-stack refresh ${path}`);
      return await manifestOf(path);
    };
    /**
     * A group `slug` of six photos `<prefix>-0` to `-5`: the first three stacked by hand with the
     * second in front, and the last kept separate.
     */
    const curated = async (slug: string, prefix: string) => {
      const photos = await stagePhotos(vfs, BATCH, prefix, 6, owner);
      for (const photo of photos) names.set((await vfs.get(ADMIN_ACCESS, photo)).id, photo.slice(photo.lastIndexOf('/') + 1, -4));
      const path = `${GROUPS}/${slug}`;
      await makeGroup(vfs, path, prefix, photos, owner);
      await cmd.shouldSucceed(`album-stack refresh ${path}`);
      await cmd.shouldSucceed(`album-stack stack ${path} ${photos.slice(0, 3).join(' ')}`);
      await cmd.shouldSucceed(`album-stack front ${path} ${photos[1]}`);
      await cmd.shouldSucceed(`album-stack separate ${path} ${photos[5]}`);
      return { path, photos };
    };
    const stackOf = (prefix: string) => `${prefix}-1 ${prefix}-0 ${prefix}-1 ${prefix}-2`;
    const promote = (line: string) => client.execJson<StagingPromoteResult>(`staging promote ${line}`);
    const undo = (journal: string | null) => client.execJson<StagingUndoResult>(`staging undo ${journal}`);

    await t.step('into an album that is there, beside its own stacks; undo takes them back', async () => {
      await curated('a1', 'lake');
      const lake = (await promote('a1 --name Lake')).album!.path;
      assertEquals(await refreshed(lake), { stacks: [stackOf('lake')], apart: ['lake-5'] });

      const { path } = await curated('a2', 'pier');
      const filed = await promote(`a2 --into ${lake}`);
      const both = { stacks: [stackOf('lake'), stackOf('pier')], apart: ['lake-5', 'pier-5'] };
      const sorted = async (read: Promise<{ stacks: string[]; apart: (string | undefined)[] }>) => {
        const { stacks, apart } = await read;
        return { stacks: stacks.sort(), apart: apart.sort() };
      };
      assertEquals(await sorted(manifestOf(lake)), both);
      assertEquals(await sorted(refreshed(lake)), both);
      const [front] = [...names].find(([, name]) => name === 'pier-1')!;
      const albumId = (await vfs.get(ADMIN_ACCESS, lake)).id;
      const [at] = (await vfs.resolveIdPaths(ADMIN_ACCESS, [front])).get(front)!;
      assertEquals((await vfs.children(ADMIN_ACCESS, `${at}/stack/${albumId}`)).length, 2);

      await undo(filed.journal);
      assertEquals(await refreshed(path), { stacks: [stackOf('pier')], apart: ['pier-5'] });
      assertEquals(await refreshed(lake), { stacks: [stackOf('lake')], apart: ['lake-5'] });
    });

    await t.step('of every group that becomes one new album', async () => {
      await curated('b1', 'dune');
      await curated('b2', 'reed');
      const { album } = await promote('b1 b2 --name Dunes');
      const { stacks, apart } = await refreshed(album!.path);
      assertEquals([stacks.sort(), apart.sort()], [[stackOf('dune'), stackOf('reed')], ['dune-5', 'reed-5']]);
    });

    await t.step('of a group filed with some photos left out, a stack being those of its photos that were filed', async () => {
      const { path, photos } = await curated('c1', 'cove');
      const whole = await promote(`c1 --name Cove --except ${photos[4]}`);
      assertEquals(await refreshed(whole.album!.path), { stacks: [stackOf('cove')], apart: ['cove-5'] });
      await undo(whole.journal);
      assertEquals(await refreshed(path), { stacks: [stackOf('cove')], apart: ['cove-5'] });

      const part = await promote(`c1 --name Cove --except ${photos[1]}`);
      assertEquals(await refreshed(part.album!.path), { stacks: ['cove-0 cove-0 cove-2'], apart: ['cove-5'] });
      await undo(part.journal);
      assertEquals(await refreshed(path), { stacks: [stackOf('cove')], apart: ['cove-5'] });
    });

    await t.step('of staged photos added to an album', async () => {
      const { photos } = await curated('d1', 'moor');
      await cmd.shouldSucceed(`mknode -t album ${ALBUMS_ROOT}/moor --as name=Moor`);
      const added = await client.execJson<AlbumAddResult>(`album add ${ALBUMS_ROOT}/moor ${photos.join(' ')}`);
      assertEquals(added.moved.length, 6);
      assertEquals(await refreshed(`${ALBUMS_ROOT}/moor`), { stacks: [stackOf('moor')], apart: ['moor-5'] });
    });

    await t.step('a refresh while a group is becoming the album does not lose its own stacks', async () => {
      await curated('e1', 'fjord');
      const unlinkMany = vfs.unlinkMany.bind(vfs);
      let during: unknown;
      vfs.unlinkMany = async (access, paths, ...rest) => {
        const outcomes = await unlinkMany(access, paths, ...rest);
        if (during === undefined && String(paths[0]).startsWith(`${ALBUMS_ROOT}/Fjord/`)) during = await refreshed(`${ALBUMS_ROOT}/Fjord`);
        return outcomes;
      };
      try {
        await promote('e1 --name Fjord');
      } finally {
        vfs.unlinkMany = unlinkMany;
      }
      assertEquals(during, { stacks: [], apart: [] });
      assertEquals(await refreshed(`${ALBUMS_ROOT}/Fjord`), { stacks: [stackOf('fjord')], apart: ['fjord-5'] });
    });

    await t.step('a hidden photo is never named in the album', async () => {
      const seeing = await testCtx.server.createShellClient();
      clients.push(seeing);
      await testCommands(seeing).shouldSucceed('hidden on --password=admin');
      const { photos } = await curated('f1', 'glade');
      for (const n of [1, 5]) await vfs.update(ADMIN_ACCESS, photos[n], { props: { mode: 0o600 | MODE_HIDDEN } });
      await cmd.shouldSucceed(`mknode -t album ${ALBUMS_ROOT}/glade --as name=Glade`);
      const filed = await seeing.execJson<StagingPromoteResult>(`staging promote f1 --into ${ALBUMS_ROOT}/glade`);
      assertEquals(filed.moved, 6);
      assertEquals(await manifestOf(`${ALBUMS_ROOT}/glade`), { stacks: ['glade-0 glade-0 glade-2'], apart: [] });
    });

    await t.step('someone who may add to the album but not change it files the photos without them', async () => {
      await cmd.shouldSucceed('user-create bo --uid 3200 && user-passwd bo --new-password secret1');
      await cmd.shouldSucceed('staging init --user bo');
      const bo = await testCtx.server.createShellClient({ username: 'bo', password: 'secret1' });
      clients.push(bo);
      const boHome = await vfs.get(ADMIN_ACCESS, '/home/bo');
      const theirs = { uid: boHome.props.uid, gid: boHome.props.gid };
      const photos = await stagePhotos(vfs, '/home/bo/staging/files/inbox', 'heath', 3, theirs);
      await makeGroup(vfs, '/home/bo/staging/albums/inbox/g1', 'Heath', photos, theirs);
      await cmd.shouldSucceed('album-stack refresh /home/bo/staging/albums/inbox/g1');
      await cmd.shouldSucceed(`album-stack stack /home/bo/staging/albums/inbox/g1 ${photos.join(' ')}`);
      const album = `${ALBUMS_ROOT}/heath`;
      await vfs.createTree(ADMIN_ACCESS, ALBUMS_ROOT, [{
        type: 'album',
        name: 'heath',
        props: { uid: 0, gid: theirs.gid, mode: 0o755 },
        attrs: { name: 'Heath' },
        children: [{ type: 'directory', name: 'files', props: { uid: 0, gid: theirs.gid, mode: 0o777 } }],
      }]);
      const filed = await bo.execJson<StagingPromoteResult>(`staging promote g1 --into ${album}`);
      assertEquals([filed.moved, filed.failed], [3, []]);
      assert(!(MEDIA_STACKS_ATTR in (await vfs.get(ADMIN_ACCESS, album)).attrs));
    });
  } finally {
    for (const client of clients) client.close();
    await testCtx.teardown();
  }
});
