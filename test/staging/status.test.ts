/**
 * `staging status` reads a staging area without writing to it: per category the staged originals
 * by kind from one aggregate (renditions and versions are not originals), with the exact copies
 * among them by where their originals lie and those still to be interpreted apart, its label, today's upload folder, and the GPX files
 * waiting for a device and GEDCOM files waiting to be imported in it.
 */
import type { StagingList, StagingStatus } from '@archive/staging/api';
import { assertEquals, assertMatch } from '@std/assert';
import { ADMIN_ACCESS, createTestContext, testCommands } from '@ein/testing';

const testCtx = createTestContext({ modules: ['archive'] });

const STAGING = '/home/anna/staging';
const BATCH = `${STAGING}/files/inbox/upload-2026-10-16`;

Deno.test({ name: 'staging status', sanitizeResources: false, sanitizeOps: false }, async (t) => {
  const { vfs } = await testCtx.setup();
  const client = await testCtx.server.createShellClient();
  const cmd = testCommands(client);
  try {
    await cmd.shouldSucceed('user-create anna --uid 3600');

    await t.step('a staging area not set up reads as not initialized, and is not made', async () => {
      const status = await client.execJson<StagingStatus>('staging status --user anna');
      assertEquals(status, { user: 'anna', initialized: false, stagingPath: STAGING, defaultCategory: 'inbox', categories: [] });
      assertEquals(await vfs.exists(ADMIN_ACCESS, STAGING), false);
    });

    await cmd.shouldSucceed('staging init --user anna');
    await cmd.shouldSucceed(`mkdir -p ${BATCH}`);
    await cmd.shouldSucceed('staging category scans --user anna --create --label "Box 3"');
    /** A file at `path` with `attrs`. */
    const file = async (path: string, attrs: Record<string, unknown>) => {
      await cmd.shouldSucceed(`mknode -t file ${path}`);
      await vfs.update(ADMIN_ACCESS, path, { attrs });
    };
    const read = { indexedAt: '2026-10-16T10:00:00Z', interpretedAt: '2026-10-16T10:00:01Z' };
    await file(`${BATCH}/waiting.jpg`, { mimetype: 'image/jpeg', size: 100 });
    const copy = (where: string) => ({ duplicate: { inbox: 'anna', sha256: 'c'.repeat(64), at: '2026-10-16T10:00:00Z', kind: 'exact', where, of: 'x' } });
    await file(`${BATCH}/dated.mp4`, { mimetype: 'video/mp4', size: 1000, ...read, takenAtUtc: '2019-06-14T10:00:00Z', ...copy('inbox') });
    await file(`${BATCH}/undated.jpg`, { mimetype: 'image/jpeg', size: 200, ...read, ...copy('library') });
    // Read, and its date not made out yet: neither undated nor without a camera so far. One that got a date another way waits for nothing, nor does one nothing can decode.
    await file(`${BATCH}/read.jpg`, { mimetype: 'image/jpeg', size: 1, indexedAt: read.indexedAt });
    await file(`${BATCH}/set.jpg`, { mimetype: 'image/jpeg', size: 1, indexedAt: read.indexedAt, takenAtUtc: '2019-06-14T10:00:00Z' });
    await file(`${BATCH}/broken.mp4`, { mimetype: 'video/mp4', size: 1, indexedAt: read.indexedAt, undecodable: 'no moov atom' });
    // An empty upload never gets indexed, so it never counts as waiting for it.
    await file(`${BATCH}/empty.jpg`, { mimetype: 'image/jpeg', size: 0 });
    await file(`${BATCH}/notes.json`, { mimetype: 'application/json', size: 10 });
    // A file's own children, and a version, are not originals.
    await cmd.shouldSucceed(`mkdir -p ${BATCH}/dated.mp4/thumbnails ${BATCH}/dated.mp4/versions`);
    await file(`${BATCH}/dated.mp4/thumbnails/grid`, { mimetype: 'image/avif', size: 5, sourceId: 'x' });
    await file(`${BATCH}/dated.mp4/versions/raw.mov`, { mimetype: 'video/quicktime', size: 5000, sourceId: 'x' });
    // A marker, with no kind: checked, and no copy.
    await file(`${STAGING}/files/scans/scan0001.tif`, {
      mimetype: 'image/tiff',
      size: 3000,
      ...read,
      duplicate: { inbox: 'anna', sha256: 'd'.repeat(64), at: '2026-10-16T10:00:00Z' },
    });
    await cmd.shouldSucceed(`mkdir -p ${STAGING}/files/scans/trip`);
    await file(`${STAGING}/files/scans/trip/hike.gpx`, { mimetype: 'application/gpx+xml', size: 10, trackPending: true });
    await file(`${STAGING}/files/scans/tree.ged`, { mimetype: 'application/x-gedcom', size: 20 });
    await file(`${STAGING}/files/scans/done.gpx`, { mimetype: 'application/gpx+xml', size: 30 });

    await t.step('each category is counted by kind, and the reading writes nothing', async () => {
      const seen: string[] = [];
      const subscription = await vfs.subscribe!(() => ADMIN_ACCESS, (event) => {
        if (event.path.startsWith(STAGING)) seen.push(`${event.type} ${event.path}`);
      });
      let status: StagingStatus;
      try {
        status = await client.execJson<StagingStatus>('staging status --user anna');
        await new Promise((resolve) => setTimeout(resolve, 20));
      } finally {
        await subscription.unsubscribe();
      }
      assertEquals(seen, []);

      assertEquals(status.initialized, true);
      assertEquals(status.categories.map((category) => category.name), ['inbox', 'scans']);
      const [inbox, scans] = status.categories;
      assertEquals(inbox.counts, {
        files: 7,
        other: 1,
        indexing: 1,
        indexed: 5,
        interpreting: 1,
        undated: 2,
        noCamera: 4,
        bytes: 1313,
        copies: { library: 1, inbox: 1 },
        near: { library: 0, inbox: 0 },
      });
      assertEquals(inbox.albumsPath, `${STAGING}/albums/inbox`);
      assertEquals([inbox.label, inbox.organizer], ['Inbox', null]);
      assertEquals(inbox.waiting, { routes: [], trees: [] });
      assertMatch(inbox.uploadPath, new RegExp(`^${STAGING}/files/inbox/upload-\\d{4}-\\d{2}-\\d{2}$`));

      assertEquals(scans.counts, {
        files: 1,
        other: 3,
        indexing: 0,
        indexed: 1,
        interpreting: 0,
        undated: 1,
        noCamera: 1,
        bytes: 3060,
        copies: { library: 0, inbox: 0 },
        near: { library: 0, inbox: 0 },
      });
      assertEquals([scans.label, scans.settings], ['Box 3', { label: 'Box 3' }]);
      assertEquals(scans.waiting, { routes: [`${STAGING}/files/scans/trip/hike.gpx`], trees: [`${STAGING}/files/scans/tree.ged`] });
    });

    await t.step('the categories named are counted alone, and one there is not is an error', async () => {
      const all = await client.execJson<StagingStatus>('staging status --user anna');
      const one = await client.execJson<StagingStatus>('staging status scans --user anna');
      assertEquals(one, { ...all, categories: all.categories.filter((category) => category.name === 'scans') });
      await cmd.shouldFailWith('staging status scans prints --user anna', 'no category prints');
    });

    await t.step('--list gives the categories without what they hold', async () => {
      const all = await client.execJson<StagingStatus>('staging status --user anna');
      const list = await client.execJson<StagingList>('staging status --list --user anna');
      assertEquals(list, {
        ...all,
        categories: all.categories.map(({ name, id, path, albumsPath, uploadPath, label, settings }) => ({ name, id, path, albumsPath, uploadPath, label, settings })),
      });
    });
  } finally {
    client.close();
    await testCtx.teardown();
  }
});
