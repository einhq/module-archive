/**
 * `face-track-repair`: the tracks of faces in videos that are among the originals are moved into the
 * database, with their content, and nothing else of that type is.
 */

import { ALBUMS_ROOT } from '@archive/paths';
import type { FaceTrackRepairAnswer } from '@archive/media/api';
import { assertEquals } from '@std/assert';
import { ADMIN_ACCESS, createTestContext, testCommands } from '@ein/testing';

const testCtx = createTestContext({ modules: ['archive'] });

Deno.test({ name: 'face-track-repair', sanitizeResources: false, sanitizeOps: false }, async (t) => {
  const { vfs } = await testCtx.setup();
  const client = await testCtx.server.createShellClient();
  const cmd = testCommands(client);
  const tierOf = async (path: string) => (await vfs.get(ADMIN_ACCESS, path)).props.tier;
  const repair = (flags = '') => client.execJson<FaceTrackRepairAnswer>(`face-track-repair ${flags}`);

  const region = `${ALBUMS_ROOT}/Regatta/files/MVI_0001.MP4/regions/face-0`;
  const [old, there, own] = [`${region}/track`, `${region.slice(0, -1)}1/track`, `${ALBUMS_ROOT}/Regatta/files/track`];
  await cmd.shouldSucceed(`mkdir -p ${region} ${region.slice(0, -1)}1`);
  for (const [path, tier] of [[old, ''], [there, '--tier db'], [own, '']]) {
    await cmd.shouldSucceed(`mknode -t file ${path} --as mimetype=application/x-ndjson ${tier}`);
    await cmd.shouldSucceed(`echo '[1,0.4,0.2,0.1,0.2]' > ${path}`);
  }

  await t.step('it says what it would move', async () => {
    assertEquals(await repair(), { checked: 2, moved: 1, failed: 0, complete: true, applied: false });
    assertEquals(await tierOf(old), undefined);
  });

  await t.step('and moves it with --apply, once', async () => {
    assertEquals(await repair('--apply'), { checked: 2, moved: 1, failed: 0, complete: true, applied: true });
    assertEquals([await tierOf(old), await tierOf(there), await tierOf(own)], ['db', 'db', undefined]);
    assertEquals((await client.execString(`cat ${old}`)).trim(), '[1,0.4,0.2,0.1,0.2]');
    assertEquals((await repair('--apply')).moved, 0);
  });
});
