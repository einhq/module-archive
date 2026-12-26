/** Album-local photo stacks: rolling adjacency, reversible fronts/exclusions and linked albums. */

import { ALBUMS_ROOT } from '@archive/paths';
import { assert, assertEquals, assertStringIncludes } from '@std/assert';
import { MODE_HIDDEN } from '@ein/client';
import { ADMIN_ACCESS, createTestContext, testCommands } from '@ein/testing';
import type { AlbumMediaStacks } from '@archive/media/media-stacks';

const testCtx = createTestContext({ modules: ['archive'], rootMount: true });
const A = Array(64).fill(1);
const B = A.map((value, index) => index < 3 ? -value : value);
const C = A.map((value, index) => index < 6 ? -value : value);

Deno.test({
  name: 'album-stack command',
  sanitizeResources: false,
  sanitizeOps: false,
}, async (t) => {
  const { vfs } = await testCtx.setup();
  const client = await testCtx.server.createShellClient();
  const cmd = testCommands(client);

  const album = async (name: string) => {
    await vfs.create(ADMIN_ACCESS, 'album', ALBUMS_ROOT, name, { attrs: { name } });
    return await vfs.get(ADMIN_ACCESS, `${ALBUMS_ROOT}/${name}`);
  };
  const photo = async (path: string, takenAt: string, vector: number[]) => {
    await cmd.shouldSucceed(`echo x > ${path}`);
    await vfs.update(ADMIN_ACCESS, path, { attrs: { mimetype: 'image/jpeg', takenAt: takenAt.replace(/Z$/, ''), takenAtUtc: takenAt } });
    await cmd.shouldSucceed(`mkdir -p ${path}/metadata`);
    await cmd.shouldSucceed(`mknode -t embedding ${path}/metadata/sscd-image --as embeddingType=sscd-image --an capacity=64 --as computedAt=2026-08-30T00:00:00Z`);
    const handle = await vfs.open(ADMIN_ACCESS, `${path}/metadata/sscd-image`, { mode: 'w' });
    try {
      await handle.write(new TextEncoder().encode(JSON.stringify(vector)));
    } finally {
      await handle.close();
    }
    return await vfs.get(ADMIN_ACCESS, path);
  };

  try {
    await cmd.shouldSucceed(`mkdir -p ${ALBUMS_ROOT}`);
    const burst = await album('burst');
    const a = await photo(`${ALBUMS_ROOT}/burst/a.jpg`, '2020-01-01T12:00:00Z', A);
    const b = await photo(`${ALBUMS_ROOT}/burst/b.jpg`, '2020-01-01T12:00:09Z', B);
    const c = await photo(`${ALBUMS_ROOT}/burst/c.jpg`, '2020-01-01T12:00:18Z', C);
    const late = await photo(`${ALBUMS_ROOT}/burst/late.jpg`, '2020-01-01T12:00:29Z', C);

    await t.step('dry-run finds a rolling chain without writing', async () => {
      const result = await client.execJson<{ changed: number; groups: number; stackedPhotos: number }>(
        `album-stack refresh ${ALBUMS_ROOT}/burst --dry-run`,
      );
      assertEquals(result.changed, 1);
      assertEquals(result.groups, 1);
      assertEquals(result.stackedPhotos, 3);
      assertEquals((await vfs.get(ADMIN_ACCESS, `${ALBUMS_ROOT}/burst`)).attrs.mediaStacks, undefined);
    });

    await t.step('refresh persists ids and materializes links without moving originals', async () => {
      await cmd.shouldSucceed(`album-stack refresh ${ALBUMS_ROOT}/burst`);
      const manifest = (await vfs.get(ADMIN_ACCESS, `${ALBUMS_ROOT}/burst`)).attrs.mediaStacks as AlbumMediaStacks;
      assertEquals(manifest.groups, [{ frontId: a.id, memberIds: [a.id, b.id, c.id] }]);
      assert(await vfs.exists(ADMIN_ACCESS, `${ALBUMS_ROOT}/burst/a.jpg`));
      assert(await vfs.exists(ADMIN_ACCESS, `${ALBUMS_ROOT}/burst/b.jpg`));
      assert(await vfs.exists(ADMIN_ACCESS, `${ALBUMS_ROOT}/burst/a.jpg/stack/${burst.id}/b.jpg`, { follow: false }));
      assertEquals((await vfs.get(ADMIN_ACCESS, `${ALBUMS_ROOT}/burst/a.jpg/stack/${burst.id}/b.jpg`, { follow: false })).props.softlink, `${ALBUMS_ROOT}/burst/b.jpg`);
    });

    await t.step('threshold is inclusive and unchanged runs repair interrupted materialization', async () => {
      const atBoundary = await client.execJson<{ groups: number }>(`album-stack refresh ${ALBUMS_ROOT}/burst --threshold 0.90625 --dry-run`);
      const aboveBoundary = await client.execJson<{ groups: number }>(`album-stack refresh ${ALBUMS_ROOT}/burst --threshold 0.90626 --dry-run`);
      assertEquals(atBoundary.groups, 1);
      assertEquals(aboveBoundary.groups, 0);

      const unchanged = await client.execJson<{ changed: number }>(`album-stack refresh ${ALBUMS_ROOT}/burst`);
      assertEquals(unchanged.changed, 0);
      await cmd.shouldSucceed(`rm -rf ${ALBUMS_ROOT}/burst/a.jpg/stack/${burst.id}`);
      const repairPreview = await client.execJson<{ changed: number }>(`album-stack refresh ${ALBUMS_ROOT}/burst --dry-run`);
      assertEquals(repairPreview.changed, 1);
      const repaired = await client.execJson<{ changed: number }>(`album-stack refresh ${ALBUMS_ROOT}/burst`);
      assertEquals(repaired.changed, 1);
      assert(await vfs.exists(ADMIN_ACCESS, `${ALBUMS_ROOT}/burst/a.jpg/stack/${burst.id}/b.jpg`, { follow: false }));
    });

    await t.step('front replacement is stable and removes the old managed view', async () => {
      await cmd.shouldSucceed(`album-stack front ${ALBUMS_ROOT}/burst ${ALBUMS_ROOT}/burst/c.jpg`);
      const manifest = (await vfs.get(ADMIN_ACCESS, `${ALBUMS_ROOT}/burst`)).attrs.mediaStacks as AlbumMediaStacks;
      assertEquals(manifest.groups[0].frontId, c.id);
      assert(await vfs.exists(ADMIN_ACCESS, `${ALBUMS_ROOT}/burst/c.jpg/stack/${burst.id}/a.jpg`, { follow: false }));
      assertEquals(await vfs.exists(ADMIN_ACCESS, `${ALBUMS_ROOT}/burst/a.jpg/stack/${burst.id}`, { follow: false }), false);

      await cmd.shouldSucceed(`album-stack refresh ${ALBUMS_ROOT}/burst`);
      assertEquals(((await vfs.get(ADMIN_ACCESS, `${ALBUMS_ROOT}/burst`)).attrs.mediaStacks as AlbumMediaStacks).groups[0].frontId, c.id);
    });

    await t.step('album-local separation breaks the chain and allow restores it', async () => {
      await cmd.shouldSucceed(`album-stack separate ${ALBUMS_ROOT}/burst ${ALBUMS_ROOT}/burst/b.jpg`);
      let manifest = (await vfs.get(ADMIN_ACCESS, `${ALBUMS_ROOT}/burst`)).attrs.mediaStacks as AlbumMediaStacks;
      assertEquals(manifest.excludedIds, [b.id]);
      assertEquals(manifest.groups, []);
      assertEquals(await vfs.exists(ADMIN_ACCESS, `${ALBUMS_ROOT}/burst/c.jpg/stack/${burst.id}`, { follow: false }), false);

      await cmd.shouldSucceed(`album-stack allow ${ALBUMS_ROOT}/burst ${ALBUMS_ROOT}/burst/b.jpg`);
      manifest = (await vfs.get(ADMIN_ACCESS, `${ALBUMS_ROOT}/burst`)).attrs.mediaStacks as AlbumMediaStacks;
      assertEquals(manifest.excludedIds, []);
      assertEquals(manifest.groups[0].memberIds, [a.id, b.id, c.id]);
    });

    await t.step('a hand-made stack joins an existing one, keeps its front and survives a refresh', async () => {
      // `late` is 11 s after `c`: outside the gap, so never in the chain by itself.
      const stacked = await client.execJson<{ focusPath: string }>(`album-stack stack ${ALBUMS_ROOT}/burst ${ALBUMS_ROOT}/burst/late.jpg ${ALBUMS_ROOT}/burst/b.jpg`);
      assertEquals(stacked.focusPath, `${ALBUMS_ROOT}/burst/a.jpg`);
      let manifest = (await vfs.get(ADMIN_ACCESS, `${ALBUMS_ROOT}/burst`)).attrs.mediaStacks as AlbumMediaStacks;
      assertEquals(manifest.groups, [{ frontId: a.id, memberIds: [a.id, b.id, c.id, late.id], manual: true }]);
      assert(await vfs.exists(ADMIN_ACCESS, `${ALBUMS_ROOT}/burst/a.jpg/stack/${burst.id}/late.jpg`, { follow: false }));

      await cmd.shouldSucceed(`album-stack refresh ${ALBUMS_ROOT}/burst`);
      manifest = (await vfs.get(ADMIN_ACCESS, `${ALBUMS_ROOT}/burst`)).attrs.mediaStacks as AlbumMediaStacks;
      assertEquals(manifest.groups, [{ frontId: a.id, memberIds: [a.id, b.id, c.id, late.id], manual: true }]);

      // Keeping the front separate takes it out of the hand-made stack, which moves on
      // to its earliest remaining member; the rest stay as chosen.
      await cmd.shouldSucceed(`album-stack separate ${ALBUMS_ROOT}/burst ${ALBUMS_ROOT}/burst/a.jpg`);
      manifest = (await vfs.get(ADMIN_ACCESS, `${ALBUMS_ROOT}/burst`)).attrs.mediaStacks as AlbumMediaStacks;
      assertEquals(manifest.groups, [{ frontId: b.id, memberIds: [b.id, c.id, late.id], manual: true }]);
      assertEquals(await vfs.exists(ADMIN_ACCESS, `${ALBUMS_ROOT}/burst/a.jpg/stack/${burst.id}`, { follow: false }), false);
      assert(await vfs.exists(ADMIN_ACCESS, `${ALBUMS_ROOT}/burst/b.jpg/stack/${burst.id}/late.jpg`, { follow: false }));

      // Stacking a kept-separate photo is the answer to keeping it separate.
      await cmd.shouldSucceed(`album-stack stack ${ALBUMS_ROOT}/burst ${ALBUMS_ROOT}/burst/a.jpg ${ALBUMS_ROOT}/burst/c.jpg`);
      manifest = (await vfs.get(ADMIN_ACCESS, `${ALBUMS_ROOT}/burst`)).attrs.mediaStacks as AlbumMediaStacks;
      assertEquals(manifest.excludedIds, []);
      assertEquals(manifest.groups, [{ frontId: b.id, memberIds: [a.id, b.id, c.id, late.id], manual: true }]);

      // Undoing it leaves what similarity finds on its own: the chain, without `late`.
      const unstacked = await client.execJson<{ focusPath: string }>(`album-stack unstack ${ALBUMS_ROOT}/burst ${ALBUMS_ROOT}/burst/late.jpg`);
      assertEquals(unstacked.focusPath, `${ALBUMS_ROOT}/burst/late.jpg`);
      manifest = (await vfs.get(ADMIN_ACCESS, `${ALBUMS_ROOT}/burst`)).attrs.mediaStacks as AlbumMediaStacks;
      assertEquals(manifest.groups, [{ frontId: a.id, memberIds: [a.id, b.id, c.id] }]);
      await cmd.shouldFail(`album-stack unstack ${ALBUMS_ROOT}/burst ${ALBUMS_ROOT}/burst/late.jpg`);

      // Back to the hand-made stack, so the later steps see the same album as before.
      await cmd.shouldSucceed(`album-stack stack ${ALBUMS_ROOT}/burst ${ALBUMS_ROOT}/burst/late.jpg ${ALBUMS_ROOT}/burst/b.jpg`);
      manifest = (await vfs.get(ADMIN_ACCESS, `${ALBUMS_ROOT}/burst`)).attrs.mediaStacks as AlbumMediaStacks;
      assertEquals(manifest.groups, [{ frontId: a.id, memberIds: [a.id, b.id, c.id, late.id], manual: true }]);
    });

    await t.step('a linked album gets an independent manifest and managed view', async () => {
      const linked = await album('linked');
      for (const [name, target] of [['one', `${ALBUMS_ROOT}/burst/a.jpg`], ['two', `${ALBUMS_ROOT}/burst/b.jpg`], ['three', `${ALBUMS_ROOT}/burst/c.jpg`]] as const) {
        await vfs.create(ADMIN_ACCESS, 'softlink', `${ALBUMS_ROOT}/linked`, name, {
          props: { uid: 0, gid: 0, mode: 0o777, softlink: target },
        });
      }
      await cmd.shouldSucceed(`album-stack refresh ${ALBUMS_ROOT}/linked`);
      const manifest = (await vfs.get(ADMIN_ACCESS, `${ALBUMS_ROOT}/linked`)).attrs.mediaStacks as AlbumMediaStacks;
      assertEquals(manifest.groups[0].memberIds, [a.id, b.id, c.id]);
      assert(await vfs.exists(ADMIN_ACCESS, `${ALBUMS_ROOT}/burst/a.jpg/stack/${linked.id}/b.jpg`, { follow: false }));
      // The burst album itself still shows its hand-made stack from `a`, untouched by this one.
      assert(await vfs.exists(ADMIN_ACCESS, `${ALBUMS_ROOT}/burst/a.jpg/stack/${burst.id}`, { follow: false }));
    });

    await t.step("a member reached through another album's links is stacked where it lives", async () => {
      // A member's links, as `album add` makes them; the second album links to those links.
      await album('added');
      await album('chained');
      for (const [name, target] of [['one', `${ALBUMS_ROOT}/burst/a.jpg`], ['two', `${ALBUMS_ROOT}/burst/b.jpg`], ['three', `${ALBUMS_ROOT}/burst/c.jpg`]] as const) {
        await vfs.create(ADMIN_ACCESS, 'softlink', `${ALBUMS_ROOT}/added`, name, { props: { uid: 5100, gid: 5100, mode: 0o777, softlink: target } });
        await vfs.create(ADMIN_ACCESS, 'softlink', `${ALBUMS_ROOT}/chained`, name, { props: { uid: 5100, gid: 5100, mode: 0o777, softlink: `../added/${name}` } });
      }
      const chained = await vfs.get(ADMIN_ACCESS, `${ALBUMS_ROOT}/chained`);
      await cmd.shouldSucceed(`album-stack refresh ${ALBUMS_ROOT}/chained`);
      const link = await vfs.get(ADMIN_ACCESS, `${ALBUMS_ROOT}/burst/a.jpg/stack/${chained.id}/b.jpg`, { follow: false });
      assertEquals(link.props.softlink, `${ALBUMS_ROOT}/burst/b.jpg`);
      const again = await client.execJson<{ changed: number }>(`album-stack refresh ${ALBUMS_ROOT}/chained`);
      assertEquals(again.changed, 0);
      await cmd.shouldSucceed(`rm -r ${ALBUMS_ROOT}/chained ${ALBUMS_ROOT}/added`);
    });

    await t.step('missing fingerprints and non-photos break chains in imported albums', async () => {
      await album('imported');
      await cmd.shouldSucceed(`mkdir ${ALBUMS_ROOT}/imported/files`);
      const first = await photo(`${ALBUMS_ROOT}/imported/files/first.jpg`, '2020-02-01T12:00:00Z', A);
      await cmd.shouldSucceed(`echo x > ${ALBUMS_ROOT}/imported/files/missing.jpg`);
      await vfs.update(ADMIN_ACCESS, `${ALBUMS_ROOT}/imported/files/missing.jpg`, {
        attrs: { mimetype: 'image/jpeg', takenAt: '2020-02-01T12:00:02', takenAtUtc: '2020-02-01T12:00:02Z' },
      });
      const last = await photo(`${ALBUMS_ROOT}/imported/files/last.jpg`, '2020-02-01T12:00:04Z', A);
      await cmd.shouldSucceed(`echo x > ${ALBUMS_ROOT}/imported/files/clip.mp4`);
      await vfs.update(ADMIN_ACCESS, `${ALBUMS_ROOT}/imported/files/clip.mp4`, {
        attrs: { mimetype: 'video/mp4', takenAt: '2020-02-01T12:00:05', takenAtUtc: '2020-02-01T12:00:05Z' },
      });
      await photo(`${ALBUMS_ROOT}/imported/files/after.jpg`, '2020-02-01T12:00:06Z', A);

      const result = await client.execJson<{ missingFingerprints: number }>(`album-stack refresh ${ALBUMS_ROOT}/imported`);
      assertEquals(result.missingFingerprints, 1);
      const manifest = (await vfs.get(ADMIN_ACCESS, `${ALBUMS_ROOT}/imported`)).attrs.mediaStacks as AlbumMediaStacks;
      assertEquals(manifest.groups, []);
      assertEquals(manifest.excludedIds, []);
      assert(first.id !== last.id);
    });

    await t.step('a refresh writes only the links that change, and none for a group that stays', async () => {
      const growing = await album('growing');
      const dir = `${ALBUMS_ROOT}/growing`;
      await photo(`${dir}/g1.jpg`, '2020-03-01T12:00:00Z', A);
      await photo(`${dir}/g2.jpg`, '2020-03-01T12:00:05Z', A);
      await cmd.shouldSucceed(`album-stack refresh ${dir}`);
      const groupPath = `${dir}/g1.jpg/stack/${growing.id}`;
      const nodeId = async (path: string) => (await vfs.get(ADMIN_ACCESS, path, { follow: false })).id;
      const groupId = await nodeId(groupPath);
      const g2Link = await nodeId(`${groupPath}/g2.jpg`);

      // A new burst frame joins: the directory and the link already there stay, one link is added.
      await photo(`${dir}/g3.jpg`, '2020-03-01T12:00:08Z', A);
      assertEquals((await client.execJson<{ changed: number }>(`album-stack refresh ${dir}`)).changed, 1);
      assertEquals(await nodeId(groupPath), groupId);
      assertEquals(await nodeId(`${groupPath}/g2.jpg`), g2Link);
      const g3Link = await nodeId(`${groupPath}/g3.jpg`);

      // A photo outside the burst changes the manifest's source but no group: no stack node is written.
      await photo(`${dir}/later.jpg`, '2020-03-01T13:00:00Z', A);
      assertEquals((await client.execJson<{ changed: number }>(`album-stack refresh ${dir}`)).changed, 1);
      assertEquals(await nodeId(groupPath), groupId);
      assertEquals(await nodeId(`${groupPath}/g2.jpg`), g2Link);
      assertEquals(await nodeId(`${groupPath}/g3.jpg`), g3Link);

      // A member kept separate loses only its own link.
      await cmd.shouldSucceed(`album-stack separate ${dir} ${dir}/g3.jpg`);
      assertEquals(await nodeId(groupPath), groupId);
      assertEquals(await nodeId(`${groupPath}/g2.jpg`), g2Link);
      assertEquals(await vfs.exists(ADMIN_ACCESS, `${groupPath}/g3.jpg`, { follow: false }), false);
    });

    await t.step('--all reuses a paged primary-fingerprint index, and leaves the suggestions out', async () => {
      await vfs.create(ADMIN_ACCESS, 'album', ALBUMS_ROOT, 'suggested', { attrs: { name: 'suggested', origin: 'auto' } });
      const result = await client.execJson<{ scanned: number; groups: number }>('album-stack refresh --all --dry-run');
      assertEquals(result.scanned, 4);
      assert(result.groups >= 2);
    });

    await t.step('an album renamed while --all runs keeps its stacks and the front chosen for one', async () => {
      await album('before');
      const [from, to] = [`${ALBUMS_ROOT}/before`, `${ALBUMS_ROOT}/After`];
      const first = await photo(`${from}/1.jpg`, '2022-05-01T12:00:00Z', A);
      const second = await photo(`${from}/2.jpg`, '2022-05-01T12:00:05Z', A);
      await cmd.shouldSucceed(`album-stack refresh ${from} && album-stack front ${from} ${from}/2.jpg`);
      // The sweep has read its index of the fingerprints when it asks for the albums.
      const query = vfs.query;
      let renamed = false;
      vfs.query = (async (...args: Parameters<typeof query>) => {
        if (!renamed && args[1].types?.includes('album')) {
          renamed = true;
          await vfs.rename(ADMIN_ACCESS, ALBUMS_ROOT, 'before', ALBUMS_ROOT, 'After');
        }
        return await query.apply(vfs, args);
      }) as typeof query;
      try {
        await cmd.shouldSucceed('album-stack refresh --all');
      } finally {
        vfs.query = query;
      }
      assert(renamed);
      const manifest = (await vfs.get(ADMIN_ACCESS, to)).attrs.mediaStacks as AlbumMediaStacks;
      assertEquals(manifest.groups, [{ frontId: second.id, memberIds: [first.id, second.id] }]);
      await cmd.shouldSucceed(`rm -rf ${to}`);
    });

    await t.step('an album that cannot be refreshed is reported, and the others are refreshed all the same', async () => {
      await cmd.shouldSucceed('user-create anna');
      const anna = (await vfs.get(ADMIN_ACCESS, '/home/anna')).props;
      const dir = `${ALBUMS_ROOT}/laid`;
      await album('laid');
      await photo(`${dir}/l1.jpg`, '2020-03-01T12:00:00Z', A);
      await photo(`${dir}/l2.jpg`, '2020-03-01T12:00:05Z', A);
      // A member's softlink where the stack's directory is written, which the administrator's
      // write does not follow.
      await vfs.create(ADMIN_ACCESS, 'softlink', `${dir}/l1.jpg`, 'stack', {
        props: { uid: anna.uid, gid: anna.gid, mode: 0o777, softlink: '/home/anna' },
      });
      await album('fresh');
      await photo(`${ALBUMS_ROOT}/fresh/f1.jpg`, '2020-04-01T12:00:00Z', A);
      await photo(`${ALBUMS_ROOT}/fresh/f2.jpg`, '2020-04-01T12:00:05Z', A);

      const result = await client.exec('album-stack refresh --all');
      assertEquals(result.success, false);
      assertStringIncludes(String(result.error), `album-stack: ${dir}: `);
      assertStringIncludes(String(result.error), 'write through a softlink owned by uid');
      const summary = await client.execJson<{ scanned: number; failed: string[] }>('album-stack refresh --all || true');
      assertEquals(summary.scanned, 6);
      assertEquals(summary.failed, [dir]);
      const manifest = (await vfs.get(ADMIN_ACCESS, `${ALBUMS_ROOT}/fresh`)).attrs.mediaStacks as AlbumMediaStacks | undefined;
      assertEquals(manifest?.groups.length, 1);
    });

    await t.step('hidden media is left out of the manifest: no stack, front or id of it', async () => {
      // The administrator here sees hidden media, as the album-metadata service does.
      await cmd.shouldSucceed('hidden on --password=admin');
      const kept = await album('kept');
      const dir = `${ALBUMS_ROOT}/kept`;
      const p1 = await photo(`${dir}/p1.jpg`, '2020-05-01T12:00:00Z', A);
      const p2 = await photo(`${dir}/p2.jpg`, '2020-05-01T12:00:05Z', A);
      const p3 = await photo(`${dir}/p3.jpg`, '2020-05-01T12:00:09Z', A);
      await cmd.shouldSucceed(`album-stack refresh ${dir}`);
      let manifest = (await vfs.get(ADMIN_ACCESS, dir)).attrs.mediaStacks as AlbumMediaStacks;
      assertEquals(manifest.groups, [{ frontId: p1.id, memberIds: [p1.id, p2.id, p3.id] }]);
      await cmd.shouldSucceed(`album-stack separate ${dir} ${dir}/p3.jpg`);
      await cmd.shouldSucceed(`album-stack allow ${dir} ${dir}/p3.jpg`);
      await cmd.shouldSucceed(`album-stack stack ${dir} ${dir}/p1.jpg ${dir}/p2.jpg ${dir}/p3.jpg`);

      // The front hidden: the stack goes on from the next photo, and nothing names the first.
      await vfs.update(ADMIN_ACCESS, `${dir}/p1.jpg`, { props: { mode: 0o700 | MODE_HIDDEN } });
      const refreshed = await client.execJson<{ changed: number }>(`album-stack refresh ${dir}`);
      assertEquals(refreshed.changed, 1);
      manifest = (await vfs.get(ADMIN_ACCESS, dir)).attrs.mediaStacks as AlbumMediaStacks;
      assertEquals(manifest.groups, [{ frontId: p2.id, memberIds: [p2.id, p3.id], manual: true }]);
      assertEquals(JSON.stringify(manifest).includes(p1.id), false);
      assertEquals(await vfs.exists(ADMIN_ACCESS, `${dir}/p1.jpg/stack/${kept.id}`, { follow: false }), false);
      assertEquals((await vfs.children(ADMIN_ACCESS, `${dir}/p2.jpg/stack/${kept.id}`)).map((entry) => entry.name), ['p3.jpg']);

      // It is not made a front, nor stacked, while it is hidden.
      const front = await client.exec(`album-stack front ${dir} ${dir}/p1.jpg`);
      assertEquals(front.success, false);
      assertStringIncludes(String(front.error), 'hidden media is not stacked');
      await cmd.shouldFail(`album-stack stack ${dir} ${dir}/p1.jpg ${dir}/p2.jpg`);

      // Shown again, it is a member again; the hand-made stack it left stays as it is.
      await vfs.update(ADMIN_ACCESS, `${dir}/p1.jpg`, { props: { mode: 0o644 } });
      await cmd.shouldSucceed(`album-stack refresh ${dir}`);
      manifest = (await vfs.get(ADMIN_ACCESS, dir)).attrs.mediaStacks as AlbumMediaStacks;
      assertEquals(manifest.groups, [{ frontId: p2.id, memberIds: [p2.id, p3.id], manual: true }]);
      await cmd.shouldSucceed(`album-stack stack ${dir} ${dir}/p1.jpg ${dir}/p2.jpg`);
      manifest = (await vfs.get(ADMIN_ACCESS, dir)).attrs.mediaStacks as AlbumMediaStacks;
      assertEquals(manifest.groups, [{ frontId: p2.id, memberIds: [p1.id, p2.id, p3.id], manual: true }]);
    });

    await t.step('a photo in a hidden album is stacked there, and not in an open album that links it', async () => {
      await cmd.shouldSucceed('hidden on --password=admin');
      await album('veiled');
      await album('open');
      const dir = `${ALBUMS_ROOT}/veiled`;
      const open = `${ALBUMS_ROOT}/open`;
      await cmd.shouldSucceed(`access-set ${dir} --hide`);
      const v1 = await photo(`${dir}/v1.jpg`, '2021-05-01T12:00:00Z', A);
      const v2 = await photo(`${dir}/v2.jpg`, '2021-05-01T12:00:05Z', A);
      await photo(`${open}/o1.jpg`, '2021-05-01T12:00:07Z', A);
      await cmd.shouldSucceed(`ln -s ${dir}/v1.jpg ${open}/v1.jpg`);

      await cmd.shouldSucceed(`album-stack refresh ${dir} && album-stack refresh ${open}`);
      const stacksOf = async (path: string) => (await vfs.get(ADMIN_ACCESS, path)).attrs.mediaStacks as AlbumMediaStacks | undefined;
      assertEquals((await stacksOf(dir))?.groups, [{ frontId: v1.id, memberIds: [v1.id, v2.id] }]);
      assertEquals((await stacksOf(open))?.groups ?? [], []);
      const refused = await client.exec(`album-stack stack ${open} ${open}/v1.jpg ${open}/o1.jpg`);
      assertEquals(refused.success, false);
      assertStringIncludes(String(refused.error), 'hidden media is not stacked');
    });
  } finally {
    client.close();
    await testCtx.teardown();
  }
});
