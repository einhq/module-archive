/**
 * The stack folders `album-stack` makes in a member's photo are the member's: Anna Andersson makes a
 * stacked photo of hers private and shares it again, and the folders follow, while the links in them
 * stay the administrator's. `album-stack-repair` gives those an earlier version made as the
 * administrator's the access of their photo, the empty ones and the hidden ones too, and leaves alone a
 * `stack` folder that holds something else, is filed elsewhere too, or is in no file. A folder links no
 * photo that someone the front is open to may not read, and the repair takes out the links to such ones. Run on the memory
 * store, and on PostgreSQL when EIN_TEST_PG is set.
 */

import type { AlbumStackRepairAnswer } from '@archive/media/api';
import type { AccessSetResult } from '@ein/api';
import { linkableTargets } from '@archive/media/stack-links';
import { ALBUMS_ROOT } from '@archive/paths';
import { ADMIN_ACCESS, createTestContext, PG_URL, pgTestContext, testCommands } from '@ein/testing';
import { isHiddenMode } from '@ein/client';
import { assertEquals } from '@std/assert';

const FAMILY = 7700;
const ANNA = 3400;
const LAKE = `${ALBUMS_ROOT}/lake`;

type Context = Parameters<typeof createTestContext>[0];

const scenario = (options: Context) => async (t: Deno.TestContext) => {
  const testCtx = createTestContext({ modules: ['archive'], boot: true, ...options });
  const { vfs } = await testCtx.setup();
  const admin = await testCtx.server.createShellClient();
  const cmd = testCommands(admin);

  const accessOf = async (path: string) => {
    const { uid, gid, mode, acl } = (await vfs.get(ADMIN_ACCESS, path, { readlink: true })).props;
    return [uid, gid, (mode & 0o777).toString(8), isHiddenMode(mode), acl ?? []];
  };
  const photo = async (name: string) => {
    const path = `${LAKE}/${name}.jpg`;
    await cmd.shouldSucceed(`echo ${name} > ${path} && chown anna:family ${path} && chmod 0770 ${path}`);
    await vfs.update(ADMIN_ACCESS, path, { attrs: { mimetype: 'image/jpeg' } });
    return path;
  };
  const linksIn = async (folder: string) => (await vfs.children(ADMIN_ACCESS, folder)).map(({ name }) => name).sort();
  /** As archive up to 0.22.21 left a folder. */
  const asBefore = async (paths: string[], props = {}) => {
    for (const ref of paths) await vfs.update(ADMIN_ACCESS, ref, { readlink: true, props: { uid: 0, gid: 0, mode: 0o750, acl: [], ...props } });
  };
  const repair = (flags = '') => admin.execJson<AlbumStackRepairAnswer>(`album-stack-repair -v ${flags}`);

  try {
    await cmd.shouldSucceed(`group-exists family || group-create family --gid ${FAMILY}`);
    await cmd.shouldSucceed(`user-create anna --uid ${ANNA} && user-passwd anna --new-password hunter2 && group-add-member family anna`);
    await cmd.shouldSucceed(`mkdir -p ${ALBUMS_ROOT}`);
    await vfs.create(ADMIN_ACCESS, 'album', ALBUMS_ROOT, 'lake', { props: { uid: ANNA, gid: FAMILY, mode: 0o770 }, attrs: { name: 'lake' } });
    const album = (await vfs.get(ADMIN_ACCESS, LAKE)).id;
    const [a, b] = [await photo('a'), await photo('b')];
    const anna = await testCtx.server.createShellClient({ username: 'anna', password: 'hunter2' });
    const asAnna = testCommands(anna);
    const [stack, links, link] = [`${a}/stack`, `${a}/stack/${album}`, `${a}/stack/${album}/b.jpg`];

    /** Anna makes the photo private, and shares it with the family again. */
    const closeAndShare = async () => {
      await asAnna.shouldSucceed(`access-set --mode 0700 ${a}`);
      assertEquals([await accessOf(stack), await accessOf(links)], [[ANNA, FAMILY, '700', false, []], [ANNA, FAMILY, '700', false, []]]);
      assertEquals((await accessOf(link)).slice(0, 3), [0, (await accessOf(link))[1], '777']);
      assertEquals(await anna.execString(`ls ${links}`, { json: false }).then((text) => text.trim()), 'b.jpg');
      await asAnna.shouldSucceed(`access-set --mode 0770 ${a}`);
      assertEquals([await accessOf(stack), await accessOf(links)], [[ANNA, FAMILY, '770', false, []], [ANNA, FAMILY, '770', false, []]]);
      assertEquals((await accessOf(link))[2], '777');
    };

    await t.step("the folders the administrator's run makes are the photo's owner's, and the links its own", async () => {
      await cmd.shouldSucceed(`album-stack refresh ${LAKE} && album-stack stack ${LAKE} ${a} ${b}`);
      assertEquals([await accessOf(stack), await accessOf(links)], [[ANNA, FAMILY, '770', false, []], [ANNA, FAMILY, '770', false, []]]);
      assertEquals(await accessOf(link), [0, 0, '777', false, []]);
      await closeAndShare();
      assertEquals((await repair()).given, 0);
    });

    await t.step('the pipeline still keeps up a stack in a photo made private', async () => {
      const c = await photo('c');
      await asAnna.shouldSucceed(`access-set --mode 0700 ${a}`);
      await cmd.shouldSucceed(`album-stack stack ${LAKE} ${a} ${c}`);
      assertEquals((await accessOf(`${links}/c.jpg`)).slice(0, 3), [0, 0, '777']);
      await cmd.shouldSucceed(`album-stack separate ${LAKE} ${c}`);
      assertEquals(await vfs.exists(ADMIN_ACCESS, `${links}/c.jpg`, { follow: false }), false);
      await asAnna.shouldSucceed(`access-set --mode 0770 ${a}`);
    });

    await t.step("folders of the administrator's keep her out until the repair has given them to her", async () => {
      await asBefore([stack, links]);
      for (const mode of ['0700', '0770']) {
        const { failed } = await anna.execJson<AccessSetResult>(`access-set --mode ${mode} ${a}`);
        assertEquals(failed > 0, true);
        await asAnna.shouldFail(`ls ${links}`);
      }

      const dry = await repair();
      assertEquals({ ...dry, paths: dry.paths?.sort() }, { checked: 1, given: 2, unlinked: 0, left: 0, failed: 0, complete: true, applied: false, paths: [stack, links] });
      assertEquals((await accessOf(stack))[0], 0);

      const applied = await repair('--apply');
      assertEquals([applied.given, applied.applied], [2, true]);
      assertEquals([await accessOf(stack), await accessOf(links)], [[ANNA, FAMILY, '770', false, []], [ANNA, FAMILY, '770', false, []]]);
      assertEquals((await accessOf(link))[0], 0);
      assertEquals((await repair('--apply')).given, 0);
      await closeAndShare();
    });

    await t.step("an album's folder made meanwhile in a stack folder of the administrator's is given the photo's group", async () => {
      await asBefore([links], { uid: ANNA });
      assertEquals((await repair('--apply')).given, 1);
      assertEquals(await accessOf(links), [ANNA, FAMILY, '770', false, []]);
    });

    await t.step('a hidden album that links a shared photo is not named by the stack in it', async () => {
      const front = await photo('front');
      await vfs.create(ADMIN_ACCESS, 'album', ALBUMS_ROOT, 'gift', { props: { uid: ANNA, gid: FAMILY, mode: 0o770 }, attrs: { name: 'gift' } });
      const gift = `${ALBUMS_ROOT}/gift`;
      await cmd.shouldSucceed(`echo surprise > ${gift}/surprise.jpg && chown anna:family ${gift}/surprise.jpg && chmod 0770 ${gift}/surprise.jpg`);
      await vfs.update(ADMIN_ACCESS, `${gift}/surprise.jpg`, { attrs: { mimetype: 'image/jpeg' } });
      await cmd.shouldSucceed(`ln -s ${front} ${gift}/front.jpg && access-set --hide ${gift} && hidden on --password=admin`);
      await cmd.shouldSucceed(`album-stack refresh ${gift} && album-stack stack ${gift} ${front} ${gift}/surprise.jpg && album-stack front ${gift} ${front}`);
      await cmd.shouldSucceed('hidden off');
      const folder = `${front}/stack/${(await vfs.get(ADMIN_ACCESS, gift)).id}`;
      const surprise = `${folder}/surprise.jpg`;
      assertEquals(await linksIn(folder), []);

      await vfs.create(ADMIN_ACCESS, 'softlink', folder, 'surprise.jpg', { props: { uid: 0, gid: 0, mode: 0o777, softlink: `${gift}/surprise.jpg` } });
      await asBefore([`${front}/stack`, folder]);
      // A link of hers to a folder high up is not looked below.
      await vfs.create(ADMIN_ACCESS, 'softlink', links, 'all', { props: { uid: ANNA, gid: FAMILY, mode: 0o777, softlink: '/' } });
      const { given, paths } = await repair('--apply');
      assertEquals([given, paths?.includes(surprise)], [2, true]);
      assertEquals([(await accessOf(folder))[0], await linksIn(folder)], [ANNA, []]);
      if (await vfs.exists(ADMIN_ACCESS, `${links}/all`, { follow: false })) await vfs.unlink(ADMIN_ACCESS, `${links}/all`, links, { readlink: true });
    });

    await t.step('a photo someone who sees the front may not read is not linked from it, and is again once they may', async () => {
      const den = `${ALBUMS_ROOT}/den`;
      await vfs.create(ADMIN_ACCESS, 'album', ALBUMS_ROOT, 'den', { props: { uid: ANNA, gid: FAMILY, mode: 0o770 }, attrs: { name: 'den' } });
      const folder = `${den}/shown.jpg/stack/${(await vfs.get(ADMIN_ACCESS, den)).id}`;
      for (const name of ['shown', 'open', 'secret']) {
        await cmd.shouldSucceed(`echo ${name} > ${den}/${name}.jpg && chown anna:family ${den}/${name}.jpg && chmod 0770 ${den}/${name}.jpg`);
        await vfs.update(ADMIN_ACCESS, `${den}/${name}.jpg`, { attrs: { mimetype: 'image/jpeg' } });
      }
      const refresh = async (path = den) => (await admin.execJson<{ changed: number }>(`album-stack refresh ${path}`)).changed;
      await cmd.shouldSucceed(
        `album-stack refresh ${den} && album-stack stack ${den} ${den}/shown.jpg ${den}/open.jpg ${den}/secret.jpg && album-stack front ${den} ${den}/shown.jpg && album-stack refresh ${den}`,
      );
      assertEquals(await linksIn(folder), ['open.jpg', 'secret.jpg']);

      await asAnna.shouldSucceed(`access-set --mode 0700 ${den}/secret.jpg`);
      // The repair takes the link out as well as a refresh does.
      const dry = await repair();
      assertEquals([dry.unlinked, dry.paths], [1, [`${folder}/secret.jpg`]]);
      assertEquals(await linksIn(folder), ['open.jpg', 'secret.jpg']);
      assertEquals((await repair('--apply')).unlinked, 1);
      assertEquals(await linksIn(folder), ['open.jpg']);
      assertEquals([await refresh(), (await repair()).unlinked], [0, 0]);
      const groups = async () => ((await vfs.get(ADMIN_ACCESS, den)).attrs.mediaStacks as { groups: { memberIds: string[] }[] }).groups;
      assertEquals((await groups())[0].memberIds.length, 3);

      await asAnna.shouldSucceed(`access-set --mode 0770 ${den}/secret.jpg`);
      assertEquals([await refresh(), await linksIn(folder)], [1, ['open.jpg', 'secret.jpg']]);
      await asAnna.shouldSucceed(`access-set --mode 0700 ${den}/secret.jpg`);
      assertEquals([await refresh(), await linksIn(folder)], [1, ['open.jpg']]);
      // The front made as private: nobody else lists its folder.
      await asAnna.shouldSucceed(`access-set --mode 0700 ${den}/shown.jpg`);
      assertEquals([await refresh(), await linksIn(folder)], [1, ['open.jpg', 'secret.jpg']]);

      // A shared photo that an album of hers alone links and stacks.
      const own = `${ALBUMS_ROOT}/own`;
      await asAnna.shouldSucceed(`access-set --mode 0770 ${den}/shown.jpg`);
      await vfs.create(ADMIN_ACCESS, 'album', ALBUMS_ROOT, 'own', { props: { uid: ANNA, gid: FAMILY, mode: 0o770 }, attrs: { name: 'own' } });
      await cmd.shouldSucceed(`echo mine > ${own}/mine.jpg && chown anna:family ${own}/mine.jpg && chmod 0770 ${own}/mine.jpg && ln -s ${den}/shown.jpg ${own}/shown.jpg`);
      await vfs.update(ADMIN_ACCESS, `${own}/mine.jpg`, { attrs: { mimetype: 'image/jpeg' } });
      await cmd.shouldSucceed(
        `album-stack refresh ${own} && album-stack stack ${own} ${den}/shown.jpg ${own}/mine.jpg && album-stack front ${own} ${den}/shown.jpg && album-stack refresh ${own}`,
      );
      const ownFolder = `${den}/shown.jpg/stack/${(await vfs.get(ADMIN_ACCESS, own)).id}`;
      assertEquals(await linksIn(ownFolder), ['mine.jpg']);
      await vfs.update(ADMIN_ACCESS, own, { props: { mode: 0o700 } });
      assertEquals([await refresh(own), await linksIn(ownFolder)], [1, []]);
    });

    await t.step('who may read a photo is told by its owner, groups, access list and the way to it', async () => {
      const BO = 3401;
      const FRIENDS = 7701;
      await cmd.shouldSucceed(`group-create friends --gid ${FRIENDS} && user-create bo --uid ${BO} && user-passwd bo --new-password hunter2 && group-add-member friends bo`);
      const judged = `${ALBUMS_ROOT}/judged`;
      await cmd.shouldSucceed(`mkdir -p ${judged}/closed && chmod 0755 ${judged} && chmod 0700 ${judged}/closed && chown anna:family ${judged}/closed`);
      type Props = { uid?: number; gid?: number; mode: number; acl?: { uid?: number; gid?: number; mode: number }[] };
      let count = 0;
      const made = async (props: Props, dir = judged) => {
        const path = `${dir}/${count++}.jpg`;
        await cmd.shouldSucceed(`echo x > ${path}`);
        await vfs.update(ADMIN_ACCESS, path, { props: { uid: ANNA, gid: FAMILY, acl: [], ...props } });
        return path;
      };
      const links = async (front: string, target: string) =>
        (await linkableTargets(vfs, [{ frontId: (await vfs.get(ADMIN_ACCESS, front)).id, albumId: 'album', targets: [target] }]))[0].has(target);

      const family = await made({ mode: 0o750 });
      await vfs.create(ADMIN_ACCESS, 'softlink', judged, 'loop.jpg', { props: { softlink: `${judged}/loop.jpg` } });
      const cases: [string, string, string, boolean][] = [
        ['the same access', family, await made({ mode: 0o640 }), true],
        ['everyone', family, await made({ mode: 0o604 }), true],
        ['the owner alone', family, await made({ mode: 0o700 }), false],
        ['another group', family, await made({ mode: 0o750, gid: FRIENDS }), false],
        ['another group and the front’s in the list', family, await made({ mode: 0o750, gid: FRIENDS, acl: [{ gid: FAMILY, mode: 0o5 }] }), true],
        ['someone else’s, whose group the owner is in', family, await made({ mode: 0o750, uid: BO }), true],
        ['someone else’s, whose group the owner is not in', await made({ mode: 0o700 }), await made({ mode: 0o750, uid: BO, gid: FRIENDS }), false],
        ['a front someone else is let into', await made({ mode: 0o750, acl: [{ uid: BO, mode: 0o5 }] }), family, false],
        ['both let them in', await made({ mode: 0o750, acl: [{ uid: BO, mode: 0o5 }] }), await made({ mode: 0o750, acl: [{ uid: BO, mode: 0o4 }] }), true],
        ['let through only', family, await made({ mode: 0o710 }), false],
        ['a front everyone is let through but not to read', await made({ mode: 0o751 }), family, true],
        ['in a closed folder', family, await made({ mode: 0o777 }, `${judged}/closed`), false],
        ['both in the closed folder', await made({ mode: 0o755 }, `${judged}/closed`), await made({ mode: 0o750 }, `${judged}/closed`), true],
        ['not there', family, `${judged}/none.jpg`, false],
        ['a link in a loop', family, `${judged}/loop.jpg`, false],
        ['a front its group may not read, whose new folder it may', await made({ mode: 0o710 }), await made({ mode: 0o700 }), false],
        ['a front of the guest’s, and one for everyone signed in', await made({ mode: 0o700, uid: 1001 }), await made({ mode: 0o750, gid: 1002 }), false],
      ];
      for (const [name, front, target, expected] of cases) assertEquals([name, await links(front, target)], [name, expected]);

      // A front filed in an open folder too is listed there by those the closed one keeps out.
      const [front, target] = [cases[12][1], cases[12][2]];
      await vfs.link(ADMIN_ACCESS, front, judged, 'filed-too.jpg');
      assertEquals(await links(front, target), false);

      // Its folder left open when the front was closed to reading, though not to passing through.
      const passed = await made({ mode: 0o751 });
      await cmd.shouldSucceed(`mkdir -p ${passed}/stack/album && chmod 0755 ${passed}/stack/album`);
      assertEquals(await links(passed, family), false);
    });

    await t.step('a stack takes a photo of the same name as one hidden since, by someone who does not see that one', async () => {
      const [names, other] = [`${ALBUMS_ROOT}/names`, `${ALBUMS_ROOT}/other`];
      await vfs.create(ADMIN_ACCESS, 'album', ALBUMS_ROOT, 'names', { props: { uid: ANNA, gid: FAMILY, mode: 0o770 }, attrs: { name: 'names' } });
      await cmd.shouldSucceed(`mkdir -p ${other}/x ${other}/y`);
      for (const path of [`${names}/front.jpg`, `${other}/x/same.jpg`, `${other}/y/same.jpg`]) {
        await cmd.shouldSucceed(`echo ${path} > ${path} && chown anna:family ${path} && chmod 0770 ${path}`);
        await vfs.update(ADMIN_ACCESS, path, { attrs: { mimetype: 'image/jpeg' } });
      }
      await cmd.shouldSucceed(`ln -s ${other}/x/same.jpg ${names}/x.jpg && ln -s ${other}/y/same.jpg ${names}/y.jpg`);
      await cmd.shouldSucceed(`album-stack refresh ${names} && album-stack stack ${names} ${names}/front.jpg ${names}/x.jpg`);
      await cmd.shouldSucceed(`album-stack front ${names} ${names}/front.jpg`);
      const folder = `${names}/front.jpg/stack/${(await vfs.get(ADMIN_ACCESS, names)).id}`;
      await cmd.shouldSucceed(`access-set --hide ${other}/x/same.jpg`);
      assertEquals((await accessOf(`${folder}/same.jpg`))[3], true);
      await cmd.shouldSucceed(`album-stack stack ${names} ${names}/front.jpg ${names}/y.jpg && album-stack front ${names} ${names}/front.jpg`);
      assertEquals((await accessOf(`${folder}/same.jpg-2`)).slice(0, 4), [0, 0, '777', false]);
    });

    await t.step('an empty one, one in a hidden photo and one in a photo shared with a person take the access of theirs', async () => {
      const [empty, hidden, shared] = [await photo('empty'), await photo('hidden'), await photo('shared')];
      for (const path of [empty, hidden, shared]) await vfs.create(ADMIN_ACCESS, 'directory', path, 'stack');
      await vfs.update(ADMIN_ACCESS, empty, { props: { mode: 0o640 } });
      await cmd.shouldSucceed(`access-set --hide ${hidden}`);
      await cmd.shouldSucceed(`access-set -m u:admin:r-x ${shared}`);
      await asBefore([empty, hidden, shared].map((path) => `${path}/stack`));

      assertEquals((await repair('--apply')).given, 3);
      assertEquals(await accessOf(`${empty}/stack`), [ANNA, FAMILY, '750', false, []]);
      assertEquals(await accessOf(`${hidden}/stack`), [ANNA, FAMILY, '770', true, []]);
      assertEquals((await accessOf(`${shared}/stack`))[4], (await accessOf(shared))[4]);
    });

    await t.step("a stack folder that is not only album-stack's is left as it is", async () => {
      const [mixed, twice] = [await photo('mixed'), await photo('twice')];
      await vfs.create(ADMIN_ACCESS, 'directory', mixed, 'stack');
      await vfs.create(ADMIN_ACCESS, 'directory', `${mixed}/stack`, 'notes');
      await vfs.create(ADMIN_ACCESS, 'directory', '/', 'stack');
      await vfs.create(ADMIN_ACCESS, 'directory', '/', 'kept');
      await vfs.link(ADMIN_ACCESS, '/kept', twice, 'stack');
      await asBefore([`${mixed}/stack`, `${mixed}/stack/notes`, '/stack', '/kept']);

      const { given, left, failed } = await repair('--apply');
      assertEquals({ given, left, failed }, { given: 0, left: 2, failed: 0 });
      for (const path of [`${mixed}/stack`, `${mixed}/stack/notes`, '/stack', '/kept']) assertEquals((await accessOf(path))[0], 0);
    });
    anna.close();
  } finally {
    admin.close();
    await testCtx.teardown();
  }
};

Deno.test({ name: "a member's stack folders: memory store", sanitizeResources: false, sanitizeOps: false }, scenario({}));

Deno.test({ name: "a member's stack folders: PostgreSQL", ignore: !PG_URL, sanitizeResources: false, sanitizeOps: false }, async (t) => {
  const pg = pgTestContext();
  try {
    await scenario({ pg: { pool: pg.pool, prefix: pg.prefix } })(t);
  } finally {
    await pg.teardown();
  }
});
