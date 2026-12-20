import { PEOPLE_ROOT } from '@archive/paths';
import { assertEquals } from '@std/assert';
import { ADMIN_ACCESS, createTestContext, testCommands } from '@ein/testing';
import type { FaceMergeResult } from '@archive/media/api';
import type { RegionAttrs } from '@archive/media/regions';

const testCtx = createTestContext({ modules: ['archive'] });

type Added = { faceId: string; facePath: string; personId: string; personPath: string };

Deno.test({
  name: 'face-merge keeps one box and the person a human decided',
  sanitizeResources: false,
  sanitizeOps: false,
}, async (t) => {
  const { vfs } = await testCtx.setup();
  const client = await testCtx.server.createShellClient();
  const cmd = testCommands(client);

  try {
    await client.exec('mkdir -p /img');
    await client.exec('mkfile /img/photo.jpg');
    await client.exec('mkfile /img/other.jpg');
    await vfs.update(ADMIN_ACCESS, '/img/photo.jpg', { attrs: { mimetype: 'image/jpeg', width: 1200, height: 800 } });
    const fileId = (await vfs.get(ADMIN_ACCESS, '/img/photo.jpg')).id;
    await cmd.shouldSucceed(`person-create ${PEOPLE_ROOT}/anna --name Anna`);
    await cmd.shouldSucceed(`person-create ${PEOPLE_ROOT}/bo --name Bo`);
    const anna = await client.execJson<{ id: string }>(`info ${PEOPLE_ROOT}/anna`);
    const bo = await client.execJson<{ id: string }>(`info ${PEOPLE_ROOT}/bo`);

    const region = (name: string, attrs: RegionAttrs) =>
      vfs.create(ADMIN_ACCESS, 'media-region', '/img/photo.jpg/regions', name, {
        attrs: { fileId, faceBox: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 }, ...attrs },
      });
    const attrsOf = async (name: string) => (await vfs.get<RegionAttrs>(ADMIN_ACCESS, `/img/photo.jpg/regions/${name}`)).attrs;
    const merge = (from: string, into: string) => client.execJson<FaceMergeResult>(`face-merge /img/photo.jpg/regions/${from} --into /img/photo.jpg/regions/${into}`);
    await vfs.ensure(ADMIN_ACCESS, 'directory', '/img/photo.jpg', 'regions');

    await t.step("a detection with nobody takes an import's person, and the import's box goes", async () => {
      const manual = await region('manual-1', { personId: anna.id, personSource: 'import', detectedBy: 'xmp' });
      await region('face-1', { confidence: 0.9, detectedBy: 'retinaface', doubt: { personId: bo.id, markedBy: 'x', markedAt: 'y' } });
      await vfs.update(ADMIN_ACCESS, `${PEOPLE_ROOT}/anna`, { attrs: { representativeFaceId: manual.id } });

      const result = await merge('manual-1', 'face-1');
      assertEquals(result.personMoved, true);
      assertEquals(result.personId, anna.id);
      assertEquals(await vfs.exists(ADMIN_ACCESS, '/img/photo.jpg/regions/manual-1'), false);
      const kept = await attrsOf('face-1');
      assertEquals([kept.personId, kept.personSource, kept.detectedBy, kept.doubt], [anna.id, 'import', 'retinaface', undefined]);
      const face = await vfs.get(ADMIN_ACCESS, '/img/photo.jpg/regions/face-1');
      assertEquals((await vfs.get<{ representativeFaceId?: string }>(ADMIN_ACCESS, `${PEOPLE_ROOT}/anna`)).attrs.representativeFaceId, face.id);
    });

    await t.step("a person's decision replaces a machine's guess, whose empty unnamed person goes", async () => {
      const guess = await client.execJson<Added>('face-add /img/photo.jpg --box 0.5,0.5,0.2,0.2 --no-crop');
      await vfs.update(ADMIN_ACCESS, guess.facePath, { attrs: { personSource: 'auto', rejectedPersonIds: [bo.id, anna.id] } });
      await region('manual-2', { personId: bo.id, personSource: 'manual' });

      const result = await merge('manual-2', guess.facePath.split('/').pop()!);
      assertEquals(result.personMoved, true);
      assertEquals(result.removedPeople, [guess.personPath]);
      const kept = await vfs.get<RegionAttrs>(ADMIN_ACCESS, guess.facePath);
      assertEquals([kept.attrs.personId, kept.attrs.rejectedPersonIds], [bo.id, [anna.id]]);
      assertEquals(await vfs.exists(ADMIN_ACCESS, guess.personPath), false);
    });

    await t.step("the kept box keeps a person a human decided, and a machine's guess stays its own", async () => {
      await region('manual-3', { personId: bo.id, personSource: 'manual' });
      await region('face-3', { personId: anna.id, personSource: 'manual' });
      assertEquals((await merge('manual-3', 'face-3')).personMoved, false);
      assertEquals((await attrsOf('face-3')).personId, anna.id);

      await region('face-4', { personId: bo.id, personSource: 'auto' });
      await region('face-5', { personId: anna.id, personSource: 'cluster' });
      assertEquals((await merge('face-4', 'face-5')).personMoved, false);
      assertEquals((await attrsOf('face-5')).personId, anna.id);
    });

    await t.step('refuses faces of different files, itself and non-regions', async () => {
      await cmd.shouldFailWith('face-merge /img/photo.jpg/regions/face-3 --into /img/other.jpg/regions/face-1', 'same file');
      await cmd.shouldFailWith('face-merge /img/photo.jpg/regions/face-3 --into /img/photo.jpg/regions/face-3', 'into itself');
      await cmd.shouldFailWith('face-merge /img/photo.jpg/regions/face-3 --into /img/photo.jpg/regions/missing', 'not a region');
      await cmd.shouldFailWith('face-merge /img/photo.jpg/regions/face-3', 'usage');
    });
  } finally {
    client.close();
    await testCtx.teardown();
  }
});
