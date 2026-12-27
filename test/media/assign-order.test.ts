/**
 * Whose faces and voices are decided first: those of new files before those found again in old ones,
 * faces and voices in one line, whatever was queued first. End to end over the bridge, the engine and
 * the media worker, with the deciding commands stubbed.
 */

import { ALBUMS_ROOT } from '@archive/paths';
import { PIPELINE_QUEUE_PATH, POOLS_PATH, QUEUES_PATH } from '@ein/paths';
import { assertEquals } from '@std/assert';
import { ADMIN_ACCESS, createTestContext, PATIENCE_MS } from '@ein/testing';

const testCtx = createTestContext({ modules: ['archive'], boot: true });

const waitFor = async (predicate: () => Promise<boolean>, what: string): Promise<void> => {
  const start = Date.now();
  while (!(await predicate())) {
    if (Date.now() - start > PATIENCE_MS) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 100));
  }
};

Deno.test({ name: 'the people of new files are decided before those of files detected again', sanitizeResources: false, sanitizeOps: false }, async () => {
  const { vfs } = await testCtx.setup();
  const client = await testCtx.server.createShellClient();
  const folder = `${ALBUMS_ROOT}/order`;

  /** A read video, so that a write to it is no discovery. */
  const video = async (name: string): Promise<string> => {
    const path = `${folder}/${name}.mp4`;
    await client.exec(`echo content > ${path}`);
    await vfs.update(ADMIN_ACCESS, path, { attrs: { mimetype: 'video/mp4', sha256: 'sha-1' } });
    await client.exec(`mkdir -p ${path}/metadata`);
    await vfs.create(ADMIN_ACCESS, 'exif', `${path}/metadata`, 'exif', { attrs: { indexedAt: '2026-01-01T00:00:00Z', sourceSha256: 'sha-1' } });
    return path;
  };
  const facesFound = async (name: string, again: boolean) =>
    await vfs.update(ADMIN_ACCESS, await video(name), { attrs: { facesAt: '2026-01-02T00:00:00Z', faceCount: 1, facesAgain: again || null } });
  const voicesFound = async (name: string, again: boolean) =>
    await vfs.update(ADMIN_ACCESS, await video(name), { attrs: { speakersAt: '2026-01-02T00:00:00Z', speakerCount: 1, voicesAgain: again || null } });
  const jobs = async (state: 'ready' | 'claimed') =>
    (await vfs.poolJobs(ADMIN_ACCESS, `${POOLS_PATH}/media`, { state: [state] })).filter((job) => job.kind === 'person-assign').length;

  try {
    // What is written before these are up reaches no one.
    for (const queue of [`${QUEUES_PATH}/archive-bridge`, PIPELINE_QUEUE_PATH]) await waitFor(() => vfs.exists(ADMIN_ACCESS, queue), queue);

    // Each says which file it was for once it may go on, so the first one holds the line meanwhile.
    await client.exec(`mkdir -p /opt/stub /tmp/order ${folder}`);
    for (const name of ['assign-faces', 'assign-speakers', 'person-cover', 'exif-extract', 'see-speakers']) {
      await client.exec(`mkfile /opt/stub/${name} && chmod 755 /opt/stub/${name}`);
      const handle = await vfs.open(ADMIN_ACCESS, `/opt/stub/${name}`, { mode: 'w' });
      const body = !name.startsWith('assign-') ? 'true\n' : 'while [ ! -e /tmp/order/go ]; do sleep 0.1; done\necho "$1" >> /tmp/order/log\n';
      await handle.write(new TextEncoder().encode(body)).finally(() => handle.close());
    }
    await client.exec(`echo 'export PATH="/opt/stub:$PATH"' >> /etc/bashrc`);

    await facesFound('first', false);
    await waitFor(async () => (await jobs('claimed')) === 1, 'the job that holds the line');

    await facesFound('old-faces', true);
    await voicesFound('old-voices', true);
    await waitFor(async () => (await jobs('ready')) === 2, 'the old files queued');
    const fresh = ['new-faces', 'new-voices'];
    await facesFound('new-faces', false);
    await voicesFound('new-voices', false);
    await waitFor(async () => (await jobs('ready')) === 2 + fresh.length, 'the new files queued');

    await client.exec('mkfile /tmp/order/go');
    const order = async () => String((await client.exec('cat /tmp/order/log')).data ?? '').trim().split('\n').map((path) => path.split('/').at(-1)?.replace('.mp4', ''));
    await waitFor(async () => (await order()).length === 3 + fresh.length, 'every file decided');
    const decided = await order();
    assertEquals([decided[0], decided.slice(1, -2).sort(), decided.slice(-2).sort()], ['first', fresh, ['old-faces', 'old-voices']]);
  } finally {
    client.close();
    await testCtx.teardown();
  }
});
