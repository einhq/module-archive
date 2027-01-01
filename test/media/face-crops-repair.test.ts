/**
 * `face-crops-repair` cuts the face crops of an animation again, from their stored boxes, and leaves
 * a still picture's and an animation without faces alone.
 */

import { ALBUMS_ROOT } from '@archive/paths';
import type { FaceCropsRepairAnswer } from '@archive/media/api';
import { assertEquals } from '@std/assert';
import { ADMIN_ACCESS, assertErrorContains, createTestContext } from '@ein/testing';
import { startStubEms, type StubAnswer } from '@ems/testing';

const fileRoot = await Deno.makeTempDir({ prefix: 'ein-face-crops-repair-' });
const testCtx = createTestContext({ modules: ['archive'], fileRoot });

Deno.test({ name: 'face-crops-repair', sanitizeResources: false, sanitizeOps: false }, async (t) => {
  const { vfs } = await testCtx.setup();
  const client = await testCtx.server.createShellClient();
  const old = startStubEms({ health: { api: '0.6.15' } });
  const stub = startStubEms({
    health: { api: '0.6.16' },
    ops: {
      'image.renditions': async (raw): Promise<StubAnswer> => {
        const { targets } = raw as unknown as { targets: { output: { path: string } }[] };
        for (const target of targets) await Deno.writeTextFile(target.output.path, 'first');
        return { result: { frame: { width: 1000, height: 800 }, targets: targets.map(() => ({ path: '', width: 1, height: 1, bytes: 5 })) } };
      },
    },
  });
  const repair = (flags = '') => client.execJson<FaceCropsRepairAnswer>(`CFG_EMS_URL=${stub.url} JSON_OUTPUT=1 face-crops-repair ${flags}`);

  /** A GIF of `frames` frames, with the crop of one face unless it has none. */
  const gif = async (name: string, frames: number, face = true) => {
    const path = `${ALBUMS_ROOT}/Regatta/files/${name}`;
    await client.exec(`mkdir -p ${ALBUMS_ROOT}/Regatta/files && printf x > ${path}`);
    await vfs.update(ADMIN_ACCESS, path, { attrs: { mimetype: 'image/gif', width: 1000, height: 800 } });
    await client.exec(`mkdir -p ${path}/metadata && mknode -t exif ${path}/metadata/exif`);
    await vfs.update(ADMIN_ACCESS, `${path}/metadata/exif`, { attrs: { raw: { FrameCount: frames } } });
    const crop = `${path}/regions/face-0/image.avif`;
    if (face) {
      const id = (await vfs.get(ADMIN_ACCESS, path)).id;
      await client.exec(`mkdir -p ${path}/regions && mknode -t media-region ${path}/regions/face-0 --as fileId=${id}`);
      await vfs.update(ADMIN_ACCESS, `${path}/regions/face-0`, { attrs: { faceBox: { x: 0.1, y: 0.2, width: 0.5, height: 0.6 } } });
      await client.exec(`mknode -p -t file ${crop} --as mimetype=image/avif --as sourceId=${id} && printf last > ${crop}`);
    }
    return crop;
  };

  try {
    const moving = await gif('moving.gif', 5);
    const still = await gif('still.gif', 1);
    await gif('faceless.gif', 5, false);

    await t.step('it says how many files, and cuts nothing', async () => {
      assertEquals(await repair(), { files: 1, cut: 0, failed: 0, applied: false });
      assertEquals(await client.execString(`cat ${moving}`), 'last');
    });

    await t.step('--apply waits for an EMS that renders the first image, then cuts the crops again', async () => {
      assertErrorContains(await client.exec(`CFG_EMS_URL=${old.url} face-crops-repair --apply`), 'update it first');
      assertEquals(await repair('--apply'), { files: 1, cut: 1, failed: 0, applied: true });
      assertEquals([await client.execString(`cat ${moving}`), await client.execString(`cat ${still}`)], ['first', 'last']);
      assertEquals((await repair('--apply')).files, 0);
    });
  } finally {
    client.close();
    await stub.close();
    await old.close();
    await testCtx.teardown();
  }
});
