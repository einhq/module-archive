/**
 * highlights: what is chosen of a period — one of a burst, spread over albums and days, starred
 * ones first, the people looked for favoured — from the cameras of chosen people while they owned
 * them, and the album of softlinks made of it. The people and cameras are invented.
 */

import { MODE_HIDDEN } from '@ein/client';
import { ALBUMS_ROOT, CAMERAS_ROOT, PEOPLE_ROOT } from '@archive/paths';
import { assert, assertEquals } from '@std/assert';
import { ADMIN_ACCESS, captureTime, createTestContext, testCommands } from '@ein/testing';
import type { AlbumAddResult, HighlightsAnswer } from '@archive/media/api';
import { PROFILE_NAME } from '@archive/media/album-profile';
import { type Candidate, pickHighlights } from '@archive/media/highlights';
import { REGION_TYPE } from '@archive/media/regions';

const candidate = (event: string, takenAtUtc: string, extra: Partial<Candidate> = {}): Candidate => ({
  media: { path: `/${event}/${takenAtUtc}`, takenAtUtc, mimetype: 'image/jpeg' },
  at: Date.parse(takenAtUtc),
  day: takenAtUtc.slice(0, 10),
  event,
  faces: 0,
  starred: false,
  staged: false,
  ...extra,
});

/** `count` pictures of one event, `minutes` apart, from 08:00 on `day`. */
const series = (event: string, day: string, count: number, minutes: number) =>
  Array.from({ length: count }, (_, i) => candidate(event, new Date(Date.parse(`${day}T08:00:00Z`) + i * minutes * 60_000).toISOString()));

Deno.test('pickHighlights', async (t) => {
  await t.step('a burst gives one, the one with most of the people in it', () => {
    const burst = ['00', '05', '10'].map((s, i) => candidate('a', `2025-06-01T10:00:${s}Z`, { faces: i === 1 ? 2 : 0 }));
    assertEquals(pickHighlights(burst, 10).map((item) => item.at), [burst[1].at]);
  });

  await t.step('a large event does not crowd out the small ones, and every day of it is seen', () => {
    const trip = ['2025-07-01', '2025-07-02', '2025-07-03', '2025-07-04'].flatMap((day) => series('trip', day, 100, 1));
    const small = ['2025-08-01', '2025-09-01', '2025-10-01'].flatMap((day) => series(day, day, 4, 1));
    const picked = pickHighlights([...trip, ...small], 20);
    assertEquals(picked.length, 20);
    assertEquals(new Set(picked.map((item) => item.day)).size, 7);
    assertEquals(picked, picked.toSorted((a, b) => a.at - b.at));
  });

  await t.step('the pictures of a day are not all from one moment of it', () => {
    const day = [...series('a', '2025-06-01', 9, 1), candidate('a', '2025-06-01T18:00:00Z')];
    assertEquals(pickHighlights(day, 2).map((item) => item.at), [day[0].at, day[9].at]);
  });

  await t.step('starred ones come first, all of a burst, which then gives no other', () => {
    const burst = ['00', '05', '10'].map((s, i) => candidate('a', `2025-06-01T10:00:${s}Z`, { starred: i > 0 }));
    const others = series('b', '2025-06-02', 5, 60);
    assertEquals(pickHighlights([...burst, ...others], 2), burst.slice(1));
    assertEquals(pickHighlights([...burst, ...others], 10).length, 7);
  });
});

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

    await t.step('refuses what it cannot do', async () => {
      await cmd.shouldFailWith('highlights 2025-13', 'expected one period');
      await cmd.shouldFailWith('highlights 2025-02-30', 'expected one period');
      await cmd.shouldFailWith('highlights 2025 --count 0', '--count must be');
      await cmd.shouldFailWith('highlights 2025 --name x', 'are for --album');
      await cmd.shouldFailWith('highlights 1950 --album', 'nothing to choose from');
      await cmd.shouldFail('highlights 2025 --owner Nobody');
    });
  } finally {
    client.close();
    await testCtx.teardown();
  }
});
