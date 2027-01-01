/**
 * highlights: what is chosen of a period — one of a burst, starred ones first, the people looked
 * for favoured — from the cameras of chosen people while they owned
 * them, the album of softlinks made of it, and that album chosen for again. The people and cameras are invented.
 */

import { MODE_HIDDEN } from '@ein/client';
import { ALBUMS_ROOT, CAMERAS_ROOT, PEOPLE_ROOT } from '@archive/paths';
import { assert, assertEquals } from '@std/assert';
import { ADMIN_ACCESS, captureTime, createTestContext, testCommands } from '@ein/testing';
import type { AlbumAddResult, HighlightsAnswer } from '@archive/media/api';
import { PROFILE_NAME } from '@archive/media/album-profile';
import { REGION_TYPE } from '@archive/media/regions';
import { readServerRecord, sweepServerRecords, writeServerRecord } from '@archive/staging/server-records';

const testCtx = createTestContext({ modules: ['archive'] });

Deno.test({ name: 'highlights', sanitizeResources: false, sanitizeOps: false }, async (t) => {
  const { vfs } = await testCtx.setup();
  const client = await testCtx.server.createShellClient();
  const cmd = testCommands(client);
  const names = (answer: HighlightsAnswer) => answer.items.map((item) => item.path.split('/').pop());
  const run = (args: string) => client.execJson<HighlightsAnswer>(`highlights ${args}`);
  const camera = (slug: string) => `${CAMERAS_ROOT}/${slug}`;
  const media = (name: string, takenAt: string, extra: Record<string, unknown> = {}, props: { mode: number } = { mode: 0o644 }) =>
    vfs.create(ADMIN_ACCESS, 'file', `${ALBUMS_ROOT}/Everything`, name, { props, attrs: { mimetype: 'image/jpeg', ...captureTime(takenAt), ...extra } });

  try {
    await cmd.shouldSucceed(`mkdir -p ${ALBUMS_ROOT} ${PEOPLE_ROOT} ${CAMERAS_ROOT}`);
    await cmd.shouldSucceed(`album create ${ALBUMS_ROOT}/Everything`);
    for (const person of ['Anna', 'Bo']) await cmd.shouldSucceed(`person-create ${PEOPLE_ROOT}/${person} --name ${person}`);
    for (const slug of ['Phone', 'Compact']) await vfs.create(ADMIN_ACCESS, 'camera', CAMERAS_ROOT, slug, { attrs: { name: slug } });
    // The phone went from Anna to Bo in the summer.
    await cmd.shouldSucceed(`mkdir -p ${camera('Phone')}/owners ${camera('Compact')}/owners`);
    await cmd.shouldSucceed(`camera-set-owner ${camera('Phone')} ${PEOPLE_ROOT}/Anna --to 2025-06`);

    await media('spring.jpg', '2025-03-01T12:00:00', { cameraPath: camera('Phone') });
    await media('june.jpg', '2025-06-30T12:00:00', { cameraPath: camera('Phone') });
    await media('autumn.jpg', '2025-10-01T12:00:00', { cameraPath: camera('Phone') });
    await media('compact.jpg', '2025-05-01T12:00:00', { cameraPath: camera('Compact') });
    await media('sent.jpg', '2025-05-02T12:00:00');
    await media('newyear.jpg', '2025-12-31T23:59:00', { cameraPath: camera('Compact') });
    await media('after.jpg', '2026-01-01T00:01:00', { cameraPath: camera('Phone') });
    await media('clip.mp4', '2025-04-01T12:00:00', { cameraPath: camera('Phone'), mimetype: 'video/mp4', duration: 12 });
    // Never chosen: a screenshot, a rendition, a long video, a recording and a hidden picture.
    await media('Screenshot_1.png', '2025-02-01T12:00:00', { cameraPath: camera('Phone'), mimetype: 'image/png' });
    await media('thumb.jpg', '2025-03-01T12:00:00', { sourceId: 'source-node-id' });
    await media('film.mp4', '2025-04-02T12:00:00', { cameraPath: camera('Phone'), mimetype: 'video/mp4', duration: 600 });
    await media('memo.mp3', '2025-04-03T12:00:00', { mimetype: 'audio/mpeg' });
    await media('secret.jpg', '2025-04-04T12:00:00', { cameraPath: camera('Phone') }, { mode: 0o600 | MODE_HIDDEN });

    await t.step('a year by its wall clock, everything of it when no camera is asked for', async () => {
      const all = await run('2025');
      assertEquals([all.from, all.to], ['2025-01-01', '2025-12-31']);
      assertEquals(names(all), ['spring.jpg', 'clip.mp4', 'compact.jpg', 'sent.jpg', 'june.jpg', 'autumn.jpg', 'newyear.jpg']);
      assertEquals(names(await run('2025-05')), ['compact.jpg', 'sent.jpg']);
      assertEquals((await run('2025 --count 3')).items.length, 3);
    });

    await t.step("--owner takes a camera's pictures from while it was theirs, and says what it left out", async () => {
      const anna = await run('2025 --owner Anna');
      assertEquals(names(anna), ['spring.jpg', 'clip.mp4', 'june.jpg']);
      assertEquals(anna.left, { otherCamera: 3, noCamera: 1 });
      assertEquals(names(await run('2025 --owner Anna --camera Compact')), ['spring.jpg', 'clip.mp4', 'compact.jpg', 'june.jpg', 'newyear.jpg']);
      assertEquals(names(await run('2025 --owner Bo')), []);
    });

    await t.step('--exclude takes an event by the path of a picture in it, and the answer says which named it', async () => {
      const spring = `${ALBUMS_ROOT}/Everything/spring.jpg`;
      const all = await run('2025');
      const event = all.events.find((one) => one.paths.includes(spring))!;
      const without = await run(`2025 --exclude ${spring} --exclude 2025-01-01`);
      assertEquals(names(without), names(all).filter((name) => name !== 'spring.jpg'));
      assertEquals(without.leftOccasions.map(({ why, path, asked }) => ({ why, path, asked })), [{ why: 'asked', path: event.path, asked: [spring] }]);
      assertEquals(names(await run(`2025 --exclude ${event.path}`)), names(without));
    });

    await t.step('a starred picture is in whatever took it, but for a camera left out', async () => {
      await cmd.shouldSucceed(`star ${ALBUMS_ROOT}/Everything/sent.jpg ${ALBUMS_ROOT}/Everything/compact.jpg`);
      const anna = await run('2025 --owner Anna --not-camera Compact');
      assertEquals(names(anna), ['spring.jpg', 'clip.mp4', 'sent.jpg', 'june.jpg']);
      assertEquals(anna.items.filter((item) => item.starred).length, 1);
    });

    await t.step('a picture its owner is in goes before the others of the day', async () => {
      const person = await vfs.get(ADMIN_ACCESS, `${PEOPLE_ROOT}/Anna`);
      await media('morning.jpg', '2025-03-01T09:00:00', { cameraPath: camera('Phone') });
      const portrait = await media('portrait.jpg', '2025-03-01T15:00:00', { cameraPath: camera('Phone') });
      await cmd.shouldSucceed(`mkdir -p ${ALBUMS_ROOT}/Everything/portrait.jpg/regions`);
      await vfs.create(ADMIN_ACCESS, REGION_TYPE, `${ALBUMS_ROOT}/Everything/portrait.jpg/regions`, 'face-0', { attrs: { personId: person.id, fileId: portrait.id } });
      assertEquals(names(await run('2025-03 --owner Anna --count 1')), ['portrait.jpg']);
    });

    await t.step('--album makes a new album of softlinks each time, and leaves the pictures where they are', async () => {
      const first = await run('2025 --owner Anna --album');
      assertEquals(first.album, `${ALBUMS_ROOT}/Highlights_2025`);
      const links = (await vfs.children(ADMIN_ACCESS, first.album!, { follow: false })).flatMap((child) =>
        child.name !== 'coverPhoto' && child.node.props.softlink ? [child.node.props.softlink] : []
      );
      assertEquals(links.sort(), first.items.map((item) => item.path).sort());
      assert(await vfs.exists(ADMIN_ACCESS, `${ALBUMS_ROOT}/Everything/spring.jpg`));
      // A picture's links do not make it a candidate twice.
      const second = await run("2025 --owner Anna --album --name 'Our year'");
      assertEquals(second.album, `${ALBUMS_ROOT}/Our_Year`);
      assertEquals(names(second), names(first));
      assertEquals((await run('2025 --owner Anna --album')).album, `${ALBUMS_ROOT}/Highlights_2025-2`);
    });

    await t.step('staging never offers the album: no profile of it is kept', async () => {
      await cmd.shouldSucceed('album-profile --all');
      const profiled = (album: string) => vfs.exists(ADMIN_ACCESS, `${album}/${PROFILE_NAME}`);
      assertEquals([await profiled(`${ALBUMS_ROOT}/Highlights_2025`), await profiled(`${ALBUMS_ROOT}/Everything`)], [false, true]);
    });

    await t.step("--staging takes the caller's own staged pictures too, which stay staged until they are filed", async () => {
      for (const [user, uid] of [['anna', 3600], ['bo', 3601]]) {
        await cmd.shouldSucceed(`user-create ${user} --uid ${uid} && user-passwd ${user} --new-password secret`);
        await cmd.shouldSucceed(`staging init --user ${user}`);
        await vfs.create(ADMIN_ACCESS, 'file', `/home/${user}/staging/files/inbox`, `${user}.jpg`, {
          props: { uid: Number(uid), mode: 0o644 },
          attrs: { mimetype: 'image/jpeg', ...captureTime('2024-05-01T12:00:00') },
        });
      }
      await cmd.shouldSucceed(`chmod 0777 ${ALBUMS_ROOT}`);
      const anna = await testCtx.server.createShellClient({ username: 'anna', password: 'secret' });
      try {
        assertEquals((await anna.execJson<HighlightsAnswer>('highlights 2024')).items, []);
        const answer = await anna.execJson<HighlightsAnswer>('highlights 2024 --staging --album');
        const staged = '/home/anna/staging/files/inbox/anna.jpg';
        assertEquals(answer.items.map((item) => [item.path, item.staged]), [[staged, true]]);
        assert(await vfs.exists(ADMIN_ACCESS, staged), 'nothing was filed');
        const target = async () => (await vfs.get(ADMIN_ACCESS, `${answer.album}/anna.jpg`, { follow: false })).props.softlink;
        assertEquals(await target(), staged);

        // Filed somewhere else, it is in the album from there.
        const { moved } = await anna.execJson<AlbumAddResult>(`album add ${ALBUMS_ROOT}/May ${staged} --create --name May`);
        assertEquals(await target(), moved[0].to);

        // Who made the album can take it back, and the picture stays.
        await testCommands(anna).shouldSucceed(`album undo ${answer.album}`);
        assertEquals([await vfs.exists(ADMIN_ACCESS, answer.album!), await vfs.exists(ADMIN_ACCESS, moved[0].to)], [false, true]);
      } finally {
        anna.close();
      }
    });

    await t.step('--update chooses again, and leaves what a person added and removed as it is', async () => {
      const linksOf = async (album: string) =>
        new Map(
          (await vfs.children(ADMIN_ACCESS, album, { follow: false })).flatMap((child) =>
            child.name !== 'coverPhoto' && child.node.props.softlink ? [[child.name, child.node] as const] : []
          ),
        );
      const albumNames = async (album: string) => [...(await linksOf(album)).keys()].sort();
      const everything = `${ALBUMS_ROOT}/Everything`;
      const { album } = await run('2025 --owner Anna --album --name Ours');
      const ours = album!;
      // The morning picture and the portrait are of spring.jpg's day.
      assertEquals(await albumNames(ours), ['clip.mp4', 'june.jpg', 'morning.jpg', 'portrait.jpg', 'sent.jpg', 'compact.jpg', 'spring.jpg'].sort());

      // Nothing happened since, so nothing changes, the links included.
      const before = await linksOf(ours);
      const same = await run('--update Ours');
      assertEquals([same.album, same.updated], [ours, { linked: 0, unlinked: 0, added: 0, removed: 0 }]);
      assertEquals([...(await linksOf(ours)).values()].map((link) => link.id).sort(), [...before.values()].map((link) => link.id).sort());

      // One is removed, one of another camera added, and a picture is taken since; what was chosen is renamed in the album.
      await cmd.shouldSucceed(`rm ${ours}/june.jpg && mv ${ours}/clip.mp4 ${ours}/film.mp4`);
      await cmd.shouldSucceed(`album add ${ours} ${everything}/autumn.jpg`);
      await media('may.jpg', '2025-05-20T12:00:00', { cameraPath: camera('Phone') });
      const again = await run(`--update ${ours}`);
      assertEquals(again.updated, { linked: 1, unlinked: 0, added: 1, removed: 1 });
      const changed = ['autumn.jpg', 'compact.jpg', 'film.mp4', 'may.jpg', 'morning.jpg', 'portrait.jpg', 'sent.jpg', 'spring.jpg'];
      assertEquals(await albumNames(ours), changed);
      // It holds the next time too, also when the removed one is starred.
      await cmd.shouldSucceed(`star ${everything}/june.jpg`);
      assertEquals((await run('--update Ours')).updated, { linked: 0, unlinked: 0, added: 1, removed: 1 });
      await cmd.shouldSucceed(`star -d ${everything}/june.jpg`);

      // An event left out by a picture of it stays so when the picture moves.
      await run(`--update Ours --exclude ${everything}/may.jpg`);
      await cmd.shouldSucceed(`album create ${ALBUMS_ROOT}/Moved && mv ${everything}/may.jpg ${ALBUMS_ROOT}/Moved/may.jpg`);
      assertEquals((await run('--update Ours')).leftOccasions.map((event) => event.why), ['asked']);
      assert(!(await albumNames(ours)).includes('may.jpg'));
      await cmd.shouldSucceed(`mv ${ALBUMS_ROOT}/Moved/may.jpg ${everything}/may.jpg`);
      await run(`--update Ours --include ${everything}/may.jpg`);
      assertEquals(await albumNames(ours), changed);

      // An event left out stays left out, and the count is of the whole album.
      await run('--update Ours --exclude 2025-03-01');
      assertEquals(await albumNames(ours), ['autumn.jpg', 'compact.jpg', 'film.mp4', 'may.jpg', 'sent.jpg']);
      await run('--update Ours --count 3');
      assertEquals(await albumNames(ours), ['autumn.jpg', 'compact.jpg', 'sent.jpg']);
      await run('--update Ours --count 90 --include 2025-03-01');
      assertEquals(await albumNames(ours), changed.map((name) => name === 'film.mp4' ? 'clip.mp4' : name).sort());

      // Put back by hand, a removed picture is one a person added; what is moved stays what was chosen.
      await cmd.shouldSucceed(`album add ${ours} ${everything}/june.jpg`);
      await cmd.shouldSucceed(`album create ${ALBUMS_ROOT}/Spring && mv ${everything}/spring.jpg ${ALBUMS_ROOT}/Spring/spring.jpg`);
      assertEquals((await run('--update Ours')).updated, { linked: 0, unlinked: 0, added: 2, removed: 0 });

      // Removed after an update saw it added, it stays out as well.
      await cmd.shouldSucceed(`rm ${ours}/june.jpg ${ours}/autumn.jpg`);
      assertEquals((await run('--update Ours')).updated, { linked: 0, unlinked: 0, added: 0, removed: 2 });

      // A chosen picture in the trash is not one a person removed from the album.
      await cmd.shouldSucceed(`trash put ${everything}/may.jpg`);
      assertEquals((await run('--update Ours')).updated?.removed, 2);
      assert(!(await albumNames(ours)).includes('may.jpg'));
    });

    await t.step('--update takes out a cover that is no longer chosen, and no other', async () => {
      const { album } = await run('2025-10 --album --name Autumn');
      await media('leaves.jpg', '2025-10-28T12:00:00', { cameraPath: camera('Phone') });
      await cmd.shouldSucceed(`album set ${album} cover ${ALBUMS_ROOT}/Everything/autumn.jpg`);
      await run('--update Autumn --count 1');
      const cover = () => vfs.exists(ADMIN_ACCESS, `${album}/coverPhoto`, { follow: false });
      assertEquals([await cover(), await vfs.exists(ADMIN_ACCESS, `${album}/autumn.jpg`)], [true, true]);
      await run('--update Autumn --exclude 2025-10-01');
      assertEquals([await cover(), await vfs.exists(ADMIN_ACCESS, `${album}/autumn.jpg`), await vfs.exists(ADMIN_ACCESS, `${album}/leaves.jpg`)], [false, false, true]);
    });

    await t.step('--update is for who may change the album, and keeps what they cannot see', async () => {
      await cmd.shouldSucceed(`chmod 0755 ${ALBUMS_ROOT}/Everything`);
      const [anna, bo] = await Promise.all(['anna', 'bo'].map((username) => testCtx.server.createShellClient({ username, password: 'secret' })));
      try {
        await vfs.create(ADMIN_ACCESS, 'file', '/home/anna/staging/files/inbox', 'own.jpg', {
          props: { uid: 3600, mode: 0o600 },
          attrs: { mimetype: 'image/jpeg', ...captureTime('2023-05-01T12:00:00') },
        });
        const { album } = await anna.execJson<HighlightsAnswer>('highlights 2023 --staging --album --access private');
        await testCommands(bo).shouldFail(`highlights --update ${album}`);
        await media('shared.jpg', '2023-08-01T12:00:00');
        // Someone who may write the album chooses from what they see, and not from the maker's staging area.
        await cmd.shouldSucceed(`chmod 0777 ${album}`);
        const answer = await bo.execJson<HighlightsAnswer>(`highlights --update ${album}`);
        assertEquals([names(answer), answer.updated], [['shared.jpg'], { linked: 1, unlinked: 0, added: 0, removed: 0 }]);
        assert(await vfs.exists(ADMIN_ACCESS, `${album}/own.jpg`, { follow: false }));
        // An administrator, who can read it, does not choose from that staging area either.
        assertEquals((await run(`--update ${album}`)).updated, { linked: 0, unlinked: 0, added: 0, removed: 0 });
        assertEquals(names(await anna.execJson<HighlightsAnswer>(`highlights --update ${album}`)), ['own.jpg', 'shared.jpg']);
      } finally {
        anna.close();
        bo.close();
      }
    });

    await t.step('links of an update that was cut off are its own, not ones a person added', async () => {
      const { album } = await run('2025-05 --album --name Cut');
      const { id } = await vfs.get(ADMIN_ACCESS, album!);
      const extra = await vfs.get(ADMIN_ACCESS, `${ALBUMS_ROOT}/Everything/newyear.jpg`);
      const record = (await readServerRecord<Record<string, unknown>>(vfs, 'highlights', id))!;
      await writeServerRecord(vfs, 'highlights', id, { ...record, linking: [extra.id] });
      await cmd.shouldSucceed(`ln -s ${ALBUMS_ROOT}/Everything/newyear.jpg ${album}/newyear.jpg`);
      assertEquals((await run('--update Cut')).updated, { linked: 0, unlinked: 1, added: 0, removed: 0 });
    });

    await t.step('the record of an album that is gone goes with the next one made, and a sweep that fails is no error', async () => {
      const recordOf = async (album: string) => `/var/lib/archive/highlights/${(await vfs.get(ADMIN_ACCESS, album)).id}`;
      const { album } = await run('2025-05 --album --name Gone');
      const record = await recordOf(album!);
      await cmd.shouldSucceed(`rm -r ${album}`);
      assert(await vfs.exists(ADMIN_ACCESS, record));
      const failing = Object.create(vfs, { getParentLinksByIds: { value: () => Promise.reject(new Error('a mount is away')) } });
      await sweepServerRecords(failing, 'highlights');
      assert(await vfs.exists(ADMIN_ACCESS, record));
      const next = await run('2025-05 --album --name Next');
      assertEquals([await vfs.exists(ADMIN_ACCESS, record), await vfs.exists(ADMIN_ACCESS, await recordOf(next.album!))], [false, true]);
    });

    await t.step('who made the album can still take it back after an update', async () => {
      const anna = await testCtx.server.createShellClient({ username: 'anna', password: 'secret' });
      try {
        const { album } = await anna.execJson<HighlightsAnswer>('highlights 2023 --album --name Undone');
        await media('later.jpg', '2023-10-01T12:00:00');
        assertEquals((await anna.execJson<HighlightsAnswer>(`highlights --update ${album}`)).updated?.linked, 1);
        await testCommands(anna).shouldSucceed(`album undo ${album}`);
        assertEquals(await vfs.exists(ADMIN_ACCESS, album!), false);
      } finally {
        anna.close();
      }
    });

    await t.step('a day at home goes with the funeral of that day, also when the funeral is left out by name', async () => {
      await cmd.shouldSucceed(`album create ${ALBUMS_ROOT}/Wake --name 'Bos begravning'`);
      const at = (album: string, name: string, time: string) =>
        vfs.create(ADMIN_ACCESS, 'file', `${ALBUMS_ROOT}/${album}`, name, { props: { mode: 0o644 }, attrs: { mimetype: 'image/jpeg', ...captureTime(time) } });
      await at('Wake', 'wake.jpg', '2023-05-01T11:00:00');
      await at('Everything', 'evening.jpg', '2023-05-01T22:00:00');
      await at('Everything', 'december.jpg', '2023-12-01T12:00:00');
      const why = async (args: string) => (await run(`2023 ${args}`)).leftOccasions.map((event) => event.why);
      assertEquals(await why(''), ['title', 'same-day']);
      assertEquals(await why(`--exclude ${ALBUMS_ROOT}/Wake`), ['asked', 'same-day']);
      assertEquals(await why(`--include ${ALBUMS_ROOT}/Wake`), []);
    });

    await t.step('refuses what it cannot do', async () => {
      await cmd.shouldFailWith('highlights 2025-13', 'expected one period');
      await cmd.shouldFailWith('highlights 2025-02-30', 'expected one period');
      await cmd.shouldFailWith('highlights 2025 --count 0', '--count must be');
      await cmd.shouldFailWith('highlights 2025 --name x', 'are for --album');
      await cmd.shouldFailWith('highlights 1950 --album', 'nothing to choose from');
      await cmd.shouldFail('highlights 2025 --owner Nobody');
      await cmd.shouldFailWith('highlights 2025 --update Ours', 'keeps the period');
      await cmd.shouldFailWith('highlights --update Ours --album', 'give one of them');
      await cmd.shouldFailWith('highlights --update Ours --name x', 'are for --album');
      await cmd.shouldFailWith('highlights --update Everything', 'is not known');
    });
  } finally {
    client.close();
    await testCtx.teardown();
  }
});
