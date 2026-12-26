/**
 * `video-faces-repair` announces `media.faces.stale` for each interlaced video whose faces an EMS that
 * may have seen one picture of it detected, whatever it found, and passes over one detected since, a
 * video that is not interlaced, one never detected, one nothing can decode and one in a trash. It
 * counts the ones nobody read for being interlaced, writes nothing without `--apply`, and refuses that
 * while EMS is such a release itself.
 */

import type { VideoFacesRepairAnswer } from '@archive/media/api';
import { ALBUMS_ROOT } from '@archive/paths';
import { EVENTS_NODE_PATH } from '@ein/paths';
import { ADMIN_ACCESS, assertErrorContains, createTestContext } from '@ein/testing';
import { startStubEms } from '@ems/testing';
import { assertEquals } from '@std/assert';

const testCtx = createTestContext({ modules: ['archive'] });

Deno.test({ name: 'video-faces-repair has the faces of interlaced videos detected again', sanitizeResources: false, sanitizeOps: false }, async (t) => {
  const { vfs } = await testCtx.setup();
  const client = await testCtx.server.createShellClient();
  const old = startStubEms({ health: { api: '0.6.11' } });
  const stub = startStubEms({
    health: { api: '0.6.12' },
    ops: {
      'faces.detect_video': {
        result: { frame: { width: 720, height: 576 }, duration: 60, interval: 1, samples: 60, faces: [] },
        producer: 'retinaface-r34+transface',
        meta: { api: '0.6.12' },
      },
    },
  });
  const run = (flags: string, url = stub.url) => client.execJson<VideoFacesRepairAnswer>(`CFG_EMS_URL=${url} JSON_OUTPUT=1 video-faces-repair ${flags}`);

  const video = async (path: string, attrs: Record<string, unknown>) => {
    await client.exec(`mkdir -p ${path.slice(0, path.lastIndexOf('/'))} && mkfile ${path}`);
    await vfs.update(ADMIN_ACCESS, path, { attrs: { mimetype: 'video/x-msvideo', facesAt: '2026-12-08T10:00:00Z', faceCount: 0, ...attrs } });
    return path;
  };
  const facts = async () =>
    (await client.execString(`cat ${EVENTS_NODE_PATH}`, { json: false })).split('\n').filter(Boolean).map((line) => JSON.parse(line)).filter((fact) =>
      fact.source === 'video-faces-repair'
    );

  try {
    if (!await vfs.exists(ADMIN_ACCESS, EVENTS_NODE_PATH)) await client.exec(`mkdir -p /dev && mkfile ${EVENTS_NODE_PATH}`);
    const album = `${ALBUMS_ROOT}/tapes`;
    const tape = await video(`${album}/tape.avi`, { interlaced: true });
    const found = await video(`${album}/found.avi`, { interlaced: true, faceCount: 2, facesEms: '0.6.11' });
    await video(`${album}/since.avi`, { interlaced: true, facesEms: '0.6.12' });
    await video(`${album}/phone.mp4`, { interlaced: false });
    await video(`${album}/unread.avi`, {});
    await video(`${album}/never.avi`, { interlaced: true, facesAt: null });
    await video(`${album}/broken.avi`, { interlaced: true, undecodable: 'no picture' });
    await video('/home/sam/.trash/1/gone.avi', { interlaced: true });

    await t.step('it says which, and writes nothing', async () => {
      const dry = await run('-v');
      assertEquals({ ...dry, paths: dry.paths?.sort() }, { interlaced: 3, announced: 2, unread: 1, applied: false, paths: [found, tape] });
      assertEquals(await facts(), []);
    });

    await t.step('--apply is refused while EMS could see one picture again', async () => {
      assertErrorContains(await client.exec(`CFG_EMS_URL=${old.url} video-faces-repair --apply`), 'update it first');
      assertEquals(await facts(), []);
    });

    await t.step('--apply announces each, in the bulk lane', async () => {
      assertEquals(await run('--apply'), { interlaced: 3, announced: 2, unread: 1, applied: true });
      const announced = await facts();
      assertEquals(announced.map((fact) => [fact.type, fact.subject, fact.lane]).sort(), [['media.faces.stale', found, 'bulk'], ['media.faces.stale', tape, 'bulk']]);
    });

    await t.step('one detected again is done', async () => {
      const out = await client.exec(`CFG_EMS_URL=${stub.url} detect-faces -f ${tape}`);
      assertEquals(out.success, true, out.error);
      assertEquals((await vfs.get(ADMIN_ACCESS, tape)).attrs.facesEms, '0.6.12');
      assertEquals((await run('-v')).paths, [found]);
    });
  } finally {
    client.close();
    await stub.close();
    await old.close();
    await testCtx.teardown();
  }
});
