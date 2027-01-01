/**
 * The faces turned to a profile: `detect-faces` stores one with a vector no search finds, unless a
 * box somebody drew stands for it; `detect-faces --profiles` adds them to a photo looked at before
 * they were kept, and changes nothing else on it; `face-profiles-repair` finds those photos.
 */

import type { FaceProfilesRepairAnswer } from '@archive/media/api';
import { ALBUMS_ROOT } from '@archive/paths';
import { STEP_EXIT_TEMPORARY } from '@ein/client';
import { EVENTS_NODE_PATH } from '@ein/paths';
import { ADMIN_ACCESS, createTestContext, testCommands } from '@ein/testing';
import { startStubEms } from '@ems/testing';
import { assertEquals } from '@std/assert';

const testCtx = createTestContext({ modules: ['archive'] });

/** A face's box and points at (x, y), frontal or turned to a full profile. */
const face = (x: number, profile: boolean, embedding: number[], confidence = 0.99) => ({
  box: { x, y: 0.2, width: 0.1, height: 0.15 },
  confidence,
  embedding,
  landmarks: [[x + 0.02, 0.24], [x + 0.08, 0.24], [x + (profile ? 0.3 : 0.05), 0.27], [x + 0.03, 0.3], [x + 0.07, 0.3]],
});

Deno.test({ name: 'faces in profile', sanitizeResources: false, sanitizeOps: false }, async (t) => {
  const { vfs } = await testCtx.setup();
  const client = await testCtx.server.createShellClient();
  const cmd = testCommands(client);
  let faces: unknown[] = [];
  const stub = startStubEms({
    ops: {
      'faces.detect': () => ({ result: { frame: { width: 1000, height: 1000 }, faces }, producer: 'retinaface-r34+transface' }),
      'image.renditions': (body) => ({
        result: { frame: { width: 1000, height: 1000 }, targets: (body.targets as unknown[]).map(() => ({ path: '', width: 200, height: 240, bytes: 1 })) },
      }),
    },
  });
  const run = async (args: string) => {
    const out = await client.exec(`CFG_EMS_URL=${stub.url} detect-faces ${args}`);
    assertEquals(out.success, true, out.error);
  };
  const attrsOf = (path: string) => vfs.get<Record<string, unknown>>(ADMIN_ACCESS, path).then((node) => node.attrs);
  const regions = async (photo: string) => (await vfs.children(ADMIN_ACCESS, `${photo}/regions`).catch(() => [])).map((entry) => entry.name).sort();
  const typeOf = async (region: string) => (await attrsOf(`${region}/embedding`)).embeddingType;
  const photo = async (name: string, attrs: Record<string, unknown> = {}) => {
    const path = `${ALBUMS_ROOT}/fest/files/${name}`;
    await cmd.shouldSucceed(`mknode -t file ${path} --as name=${name} --as mimetype=image/jpeg --an width=1000 --an height=1000`);
    await vfs.update(ADMIN_ACCESS, path, { attrs });
    return path;
  };
  /** As archive left a photo it detected without profiles. */
  const before = { facesAt: '2026-12-08T10:00:00Z', faceCount: 1, facesBy: 'retinaface-r34+transface' };

  try {
    await client.exec(`mkdir -p ${ALBUMS_ROOT}/fest/files /dev`);
    if (!await vfs.exists(ADMIN_ACCESS, EVENTS_NODE_PATH)) await client.exec(`mkfile ${EVENTS_NODE_PATH}`);

    await t.step('a profile is a face, its vector of a type of its own', async () => {
      faces = [face(0.1, false, [1, 0]), face(0.5, true, [0, 1])];
      const path = await photo('new.jpg');
      await run(path);
      assertEquals(await regions(path), ['face-0', 'face-1']);
      assertEquals([await typeOf(`${path}/regions/face-0`), await typeOf(`${path}/regions/face-1`)], ['face_transface', 'face_transface_profile']);
      const file = await attrsOf(path);
      assertEquals([file.faceCount, file.facesProfiles], [2, true]);
    });

    await t.step('one somebody drew a box round gets no second box', async () => {
      faces = [face(0.1, false, [1, 0]), face(0.5, true, [0, 1])];
      const path = await photo('drawn.jpg');
      await client.exec(`mkdir -p ${path}/regions`);
      for (const [name, x] of [['manual-0', 0.05], ['manual-1', 0.45]] as const) {
        await vfs.create(ADMIN_ACCESS, 'media-region', `${path}/regions`, name, { attrs: { faceBox: { x, y: 0.1, width: 0.2, height: 0.3 }, personId: name } });
      }
      await run(path);
      assertEquals(await regions(path), ['face-0', 'manual-0', 'manual-1']);
    });

    await t.step('--profiles adds the profiles an earlier detection left out, and nothing else', async () => {
      const path = await photo('old.jpg', before);
      await client.exec(`mkdir -p ${path}/regions`);
      const anna = await vfs.create(ADMIN_ACCESS, 'media-region', `${path}/regions`, 'face-2', {
        attrs: { faceBox: { x: 0.1, y: 0.2, width: 0.1, height: 0.15 }, confidence: 0.9, personId: 'anna', personSource: 'auto' },
      });
      // The face there, a face somebody removed, a profile, and a profile kept as a tag.
      await vfs.create(ADMIN_ACCESS, 'media-region', `${path}/regions`, 'face-3', {
        attrs: { faceBox: { x: 0.8, y: 0.2, width: 0.1, height: 0.15 }, personId: 'bo', personSource: 'manual' },
      });
      faces = [face(0.1, false, [1, 0]), face(0.3, false, [1, 1]), face(0.5, true, [0, 1]), face(0.8, true, [0, 1])];
      await run(`--profiles ${path}`);
      assertEquals(await regions(path), ['face-2', 'face-3', 'face-4']);
      assertEquals(await typeOf(`${path}/regions/face-4`), 'face_transface_profile');
      const kept = await vfs.get<Record<string, unknown>>(ADMIN_ACCESS, `${path}/regions/face-2`);
      assertEquals([kept.id, kept.attrs.confidence, kept.attrs.personId], [anna.id, 0.9, 'anna']);
      const file = await attrsOf(path);
      // No new `facesAt`, which would have every face of the photo decided again.
      assertEquals([file.faceCount, file.facesProfiles, file.facesAgain, file.facesAt], [2, true, undefined, before.facesAt]);

      const asked = stub.requests.length;
      await run(`--profiles ${path}`);
      assertEquals(stub.requests.length, asked, 'done once');
    });

    await t.step('--profiles on a photo without one only marks it', async () => {
      const path = await photo('none.jpg', before);
      faces = [face(0.1, false, [1, 0])];
      await run(`--profiles ${path}`);
      const file = await attrsOf(path);
      assertEquals([file.facesAt, file.faceCount, file.facesAgain, file.facesProfiles], [before.facesAt, 1, undefined, true]);
      assertEquals(await regions(path), []);
    });

    await t.step('face-profiles-repair announces the photos still to look through, in the bulk lane', async () => {
      const owed = await photo('owed.jpg', before);
      await photo('never.jpg');
      await photo('other-models.jpg', { ...before, facesBy: 'older' });
      await photo('broken.jpg', { ...before, undecodable: 'no picture' });
      const facts = async () =>
        (await client.execString(`cat ${EVENTS_NODE_PATH}`, { json: false })).split('\n').filter(Boolean).map((line) => JSON.parse(line)).filter((fact) =>
          fact.source === 'face-profiles-repair'
        );
      assertEquals(await client.execJson<FaceProfilesRepairAnswer>('face-profiles-repair -v'), { announced: 1, applied: false, more: false, paths: [owed] });
      assertEquals(await facts(), []);
      // Anything else the media workers have ready goes first.
      await client.exec('mkdir -p /pools');
      await cmd.shouldSucceed('mknode -t pool /pools/media');
      await cmd.shouldSucceed('pool add /pools/media --kind transcribe');
      const waits = await client.execString('POOLS_PATH=/pools face-profiles-repair --apply 2>/dev/null; echo "exit $?"', { json: false });
      assertEquals(waits.trim(), `exit ${STEP_EXIT_TEMPORARY}`);
      assertEquals(await facts(), []);

      assertEquals(await client.execJson<FaceProfilesRepairAnswer>('face-profiles-repair --apply'), { announced: 1, applied: true, more: false });
      assertEquals((await facts()).map((fact) => [fact.type, fact.subject, fact.lane, fact.data.mimetype]), [['media.faces.profiles-owed', owed, 'bulk', 'image/jpeg']]);
    });
  } finally {
    client.close();
    await stub.close();
    await testCtx.teardown();
  }
});
