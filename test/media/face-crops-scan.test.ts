/**
 * `face-crops-scan` announces `media.faces.crops-lost` once for each picture or video whose face
 * crops core found lost (`lostAt`), in any tree, and passes over a crop that is there or was only
 * never written, a lost file that is no crop, a file nothing can decode and one in a trash.
 */

import type { FaceCropsScanAnswer } from '@archive/media/api';
import { ALBUMS_ROOT } from '@archive/paths';
import { EVENTS_NODE_PATH } from '@ein/paths';
import { ADMIN_ACCESS, createTestContext } from '@ein/testing';
import { assertEquals } from '@std/assert';

const testCtx = createTestContext({ modules: ['archive'] });

Deno.test({ name: 'face-crops-scan announces the files whose crops were lost', sanitizeResources: false, sanitizeOps: false }, async (t) => {
  const { vfs } = await testCtx.setup();
  const client = await testCtx.server.createShellClient();
  const lost = { size: 0, lostAt: '2026-12-01T10:00:00Z' };

  /** A file with a face per entry of `crops`, each crop's node given those attrs. */
  const file = async (path: string, crops: Record<string, unknown>[], attrs: Record<string, unknown> = {}) => {
    await client.exec(`mkdir -p ${path.slice(0, path.lastIndexOf('/'))} && mkfile ${path}`);
    await vfs.update(ADMIN_ACCESS, path, { attrs: { mimetype: 'image/jpeg', ...attrs } });
    for (const [i, crop] of crops.entries()) {
      await client.exec(`mknode -p -t media-region ${path}/regions/face-${i} && mkfile ${path}/regions/face-${i}/image.avif`);
      await vfs.update(ADMIN_ACCESS, `${path}/regions/face-${i}/image.avif`, { attrs: { mimetype: 'image/avif', sourceId: 'x', ...crop } });
    }
  };

  try {
    if (!await vfs.exists(ADMIN_ACCESS, EVENTS_NODE_PATH)) await client.exec(`mkdir -p /dev && mkfile ${EVENTS_NODE_PATH}`);
    const album = `${ALBUMS_ROOT}/a`;
    await file(`${album}/two-lost.jpg`, [lost, lost, { size: 9 }]);
    await file(`${album}/there.jpg`, [{ size: 9 }]);
    await file(`${album}/never-cut.jpg`, [{}]);
    await file(`${album}/broken.jpg`, [lost], { undecodable: 'no picture' });
    await file('/home/sam/.trash/1/gone.jpg', [lost]);
    await file('/home/sam/portrait.jpg', [lost]);
    await client.exec(`mkdir -p ${album}/there.jpg/thumbnails && mkfile ${album}/there.jpg/thumbnails/320x320.avif`);
    await vfs.update(ADMIN_ACCESS, `${album}/there.jpg/thumbnails/320x320.avif`, { attrs: { sourceId: 'x', ...lost } });

    await t.step('a dry run counts them and announces nothing', async () => {
      assertEquals(await client.execJson<FaceCropsScanAnswer>('face-crops-scan -n'), { lost: 4, announced: 2, waiting: false });
    });

    await t.step('each file is announced once, in the bulk lane', async () => {
      assertEquals((await client.execJson<FaceCropsScanAnswer>('face-crops-scan')).announced, 2);
      const facts = (await client.execString(`cat ${EVENTS_NODE_PATH}`, { json: false })).split('\n').filter(Boolean).map((line) => JSON.parse(line));
      const announced = facts.filter((fact) => fact.type === 'media.faces.crops-lost');
      assertEquals(announced.map((fact) => fact.subject).sort(), [`${album}/two-lost.jpg`, '/home/sam/portrait.jpg']);
      assertEquals(announced.map((fact) => fact.lane), ['bulk', 'bulk']);
    });
  } finally {
    client.close();
    await testCtx.teardown();
  }
});
