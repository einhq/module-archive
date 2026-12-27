/**
 * The stack folders `album-stack` makes in a member's photo are the member's: Anna Andersson makes a
 * stacked photo of hers private and shares it again, and the folders follow, while the links in them
 * stay the administrator's. `album-stack-repair` gives those an earlier version made as the
 * administrator's the access of their photo, the empty ones and the hidden ones too, and leaves alone a
 * `stack` folder that holds something else, is filed elsewhere too, or is in no file. Run on the memory
 * store, and on PostgreSQL when EIN_TEST_PG is set.
 */

import type { AlbumStackRepairAnswer } from '@archive/media/api';
import type { AccessSetResult } from '@ein/api';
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
      assertEquals({ ...dry, paths: dry.paths?.sort() }, { checked: 1, given: 2, left: 0, failed: 0, complete: true, applied: false, paths: [stack, links] });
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
      assertEquals((await accessOf(surprise)).slice(0, 4), [ANNA, FAMILY, '770', true]);
      assertEquals((await anna.execString(`ls ${folder}`, { json: false })).trim(), '');

      await vfs.update(ADMIN_ACCESS, surprise, { readlink: true, props: { uid: 0, gid: 0, mode: 0o777 } });
      await asBefore([`${front}/stack`, folder]);
      // A link of hers to a folder high up is not looked below.
      await vfs.create(ADMIN_ACCESS, 'softlink', links, 'all', { props: { uid: ANNA, gid: FAMILY, mode: 0o777, softlink: '/' } });
      assertEquals((await repair('--apply')).given, 2);
      assertEquals([(await accessOf(folder))[0], (await accessOf(surprise))[3]], [ANNA, true]);
      await vfs.unlink(ADMIN_ACCESS, `${links}/all`, links, { readlink: true });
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
