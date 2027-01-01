/**
 * Camera registry commands: list / info / update / owners, and the two that
 * exist because a camera is usually registered *after* its photos were indexed —
 * `camera-scan` (which cameras is the archive holding that nothing is registered
 * for) and `camera-relink` (go and attach the files a newly registered one took).
 */

import { CAMERAS_ROOT, LOCATIONS_ROOT, PEOPLE_ROOT } from '@archive/paths';
import type { CameraListEntry, FolderScanResult, ScanResult } from '@archive/camera/api';
import type { TrackHomes } from '@archive/location/api';
import { assertEquals } from '@std/assert';
import { ADMIN_ACCESS } from '@ein/testing';
import { captureTime, createTestContext, type ShellClient, testCommands } from '@ein/testing';
import { mkTracker, positionOf } from '../location/tracker.ts';

const testCtx = createTestContext({ modules: ['archive'] });

type CameraSummary = { id: string; name: string; serialNumber?: string; timezone?: string };
type CameraInfo = { name: string; owners: { name: string; path: string; from?: string; to?: string }[] };
type Relink = { linked: number; retimed: number; skipped: number };
type RelinkAll = Relink & { cameras: { camera: string; linked: number }[]; unmatchable: number; failed: number };

/** The hand-typed source and the attrs the resolver derives from it. */
type Times = { whenManual?: string; takenAt?: string; takenAtUtc?: string; takenAtSource?: string; digitized?: boolean };

Deno.test({
  name: 'camera commands',
  sanitizeResources: false,
  sanitizeOps: false,
}, async (t) => {
  const { vfs } = await testCtx.setup();
  const client: ShellClient = await testCtx.server.createShellClient();
  const cmd = testCommands(client);

  /** A media file with the exif node the pipeline would have written. */
  const media = async (path: string, exif: Record<string, unknown>) => {
    await client.exec(`echo bytes > '${path}'`);
    await vfs.update(ADMIN_ACCESS, path, { attrs: { mimetype: 'image/jpeg', ...captureTime('2009-05-01T10:00:00') } });
    await vfs.ensure(ADMIN_ACCESS, 'directory', path, 'metadata');
    await vfs.ensure(ADMIN_ACCESS, 'exif', `${path}/metadata`, 'exif');
    await vfs.update(ADMIN_ACCESS, `${path}/metadata/exif`, { attrs: { indexedAt: '2020-01-01T00:00:00Z', ...exif } });
  };

  try {
    await client.exec(`mkdir -p ${CAMERAS_ROOT} && mkdir -p ${PEOPLE_ROOT} && mkdir -p /shots`);

    await t.step('camera-create derives its path from the name', async () => {
      await cmd.shouldSucceed('camera-create --name "Canon EOS 5D Mark III" --serial SER-1');
      assertEquals(await vfs.exists(ADMIN_ACCESS, `${CAMERAS_ROOT}/Canon_EOS_5D_Mark_III`), true);

      const attrs = await client.execJson<{ name: string; serialNumber: string }>(`attrs ${CAMERAS_ROOT}/Canon_EOS_5D_Mark_III`);
      assertEquals(attrs.name, 'Canon EOS 5D Mark III');
      assertEquals(attrs.serialNumber, 'SER-1');
    });

    await t.step('camera-list reads the listing, not a name array', async () => {
      const cameras = await client.execJson<CameraSummary[]>('camera-list');
      assertEquals(cameras.length, 1);
      assertEquals(cameras[0].id, 'Canon_EOS_5D_Mark_III');
      assertEquals(cameras[0].serialNumber, 'SER-1');
    });

    await t.step('camera-list --count adds how many files each took, and the years of the first and the last', async () => {
      const canon = `${CAMERAS_ROOT}/Canon_EOS_5D_Mark_III`;
      await cmd.shouldSucceed('mkdir -p /counted && for name in a b undated gone; do echo $name > /counted/$name.jpg; done');
      const taken = { a: '2009-05-01T10:00:00', b: '2012-01-01T00:00:00', undated: undefined, gone: '2020-01-01T00:00:00' };
      for (const [name, at] of Object.entries(taken)) {
        await vfs.update(ADMIN_ACCESS, `/counted/${name}.jpg`, { attrs: { cameraPath: canon, ...(at ? captureTime(at) : {}) } });
      }
      await cmd.shouldSucceed(`trash put /counted/gone.jpg && ln -s /counted/a.jpg ${canon}/coverPhoto`);

      const [counted] = await client.execJson<CameraListEntry[]>('camera-list --count');
      assertEquals([counted.cover, counted.files, counted.firstYear, counted.lastYear], ['/counted/a.jpg', 3, 2009, 2012]);
      const [plain] = await client.execJson<CameraListEntry[]>('camera-list');
      assertEquals([plain.cover, plain.files, plain.firstYear], ['/counted/a.jpg', undefined, undefined]);
      await cmd.shouldFailWith('camera-list --counts', 'unknown flag');

      await cmd.shouldSucceed(`rm -r /counted ${canon}/coverPhoto`);
      assertEquals((await client.execJson<CameraListEntry[]>('camera-list --count'))[0].files, 0, 'one that took nothing says so');
    });

    await t.step('camera-update writes camera field names, and --clear removes', async () => {
      await cmd.shouldSucceed(`camera-update ${CAMERAS_ROOT}/Canon_EOS_5D_Mark_III --timezone Europe/Stockholm --description note`);
      let attrs = await client.execJson<{ timezone?: string; description?: string }>(`attrs ${CAMERAS_ROOT}/Canon_EOS_5D_Mark_III`);
      assertEquals(attrs.timezone, 'Europe/Stockholm');

      await cmd.shouldSucceed(`camera-update ${CAMERAS_ROOT}/Canon_EOS_5D_Mark_III --clear timezone --clear description`);
      attrs = await client.execJson<{ timezone?: string; description?: string }>(`attrs ${CAMERAS_ROOT}/Canon_EOS_5D_Mark_III`);
      assertEquals(attrs.timezone, undefined);
      assertEquals(attrs.description, undefined);
    });

    await t.step('camera-update refuses a timezone ICU does not know', async () => {
      await cmd.shouldFail(`camera-update ${CAMERAS_ROOT}/Canon_EOS_5D_Mark_III --timezone Mars/Olympus`);
    });

    await t.step('camera-update keeps clip days as a number, and refuses an unknown trigger or days that are no whole number', async () => {
      await cmd.shouldSucceed(`camera-update ${CAMERAS_ROOT}/Canon_EOS_5D_Mark_III --clips motion --clip-days 7`);
      const attrs = await client.execJson<{ clips?: string; clipDays?: unknown }>(`attrs ${CAMERAS_ROOT}/Canon_EOS_5D_Mark_III`);
      assertEquals([attrs.clips, attrs.clipDays], ['motion', 7]);
      await cmd.shouldFailWith(`camera-update ${CAMERAS_ROOT}/Canon_EOS_5D_Mark_III --clips always`, 'unknown --clips');
      await cmd.shouldFailWith(`camera-update ${CAMERAS_ROOT}/Canon_EOS_5D_Mark_III --clip-days 1.5`, 'whole number');
      await cmd.shouldSucceed(`camera-update ${CAMERAS_ROOT}/Canon_EOS_5D_Mark_III --clear clips --clear clip-days`);
    });

    await t.step('camera-create refuses a timezone ICU does not know, and makes nothing', async () => {
      await cmd.shouldFailWith('camera-create --name "Mars Rover" --timezone Mars/Olympus', 'unknown timezone');
      assertEquals(await vfs.exists(ADMIN_ACCESS, `${CAMERAS_ROOT}/Mars_Rover`), false);
    });

    await t.step('an owner is a dated pair, and camera-info reports both halves', async () => {
      await cmd.shouldSucceed(`person-create ${PEOPLE_ROOT}/anna --name Anna`);
      await cmd.shouldSucceed(`camera-set-owner ${CAMERAS_ROOT}/Canon_EOS_5D_Mark_III ${PEOPLE_ROOT}/anna --from 2012 --to 2015`);

      const info = await client.execJson<CameraInfo>(`camera-info ${CAMERAS_ROOT}/Canon_EOS_5D_Mark_III`);
      assertEquals(info.owners.length, 1);
      assertEquals(info.owners[0].name, 'Anna');
      assertEquals(info.owners[0].from, '2012');
      assertEquals(info.owners[0].to, '2015');

      // The person half exists too, or the relation is only half written.
      assertEquals(await vfs.exists(ADMIN_ACCESS, `${PEOPLE_ROOT}/anna/cameras/Canon_EOS_5D_Mark_III`), true);
    });

    await t.step('camera-timeline shows each owner getting and giving up the camera', async () => {
      type Feed = { name: string; entries: Array<{ kind: string; date: string; title: string; ownerPath?: string; eventType?: string }> };
      const feed = await client.execJson<Feed>(`camera-timeline ${CAMERAS_ROOT}/Canon_EOS_5D_Mark_III --no-albums`);
      assertEquals(feed.entries.map((e) => e.eventType), ['owned-to', 'owned-from']);
      assertEquals(feed.entries[1].title, `Anna started using ${feed.name}`);
      // Owned by the person, so the card leads to them rather than back here.
      assertEquals(feed.entries[1].ownerPath, `${PEOPLE_ROOT}/anna`);
    });

    await t.step("camera-timeline shows an event added to the camera, as the page's Add event writes it", async () => {
      const camera = `${CAMERAS_ROOT}/Canon_EOS_5D_Mark_III`;
      await cmd.shouldSucceed(`person-add-event ${camera} --type generic --date 2014-06 --body "Sent in for a new shutter"`);
      type Feed = { entries: Array<{ kind: string; date: string; title: string; ownerPath?: string; description?: string }> };
      const feed = await client.execJson<Feed>(`camera-timeline ${camera} --no-albums`);
      const event = feed.entries.find((entry) => entry.kind === 'event' && entry.ownerPath === camera);
      assertEquals(event?.date, '2014-06');
      // A one-line body is its title, said once.
      assertEquals(event?.title, 'Sent in for a new shutter');
      assertEquals(event?.description, undefined);
    });

    await t.step('camera-set-owner --update rewrites the dates on both halves', async () => {
      await cmd.shouldFail(`camera-set-owner ${CAMERAS_ROOT}/Canon_EOS_5D_Mark_III ${PEOPLE_ROOT}/anna --from 2013`); // exists
      await cmd.shouldFail(`camera-set-owner ${CAMERAS_ROOT}/Canon_EOS_5D_Mark_III ${PEOPLE_ROOT}/anna --update --from soon`);
      await cmd.shouldSucceed(`camera-set-owner ${CAMERAS_ROOT}/Canon_EOS_5D_Mark_III ${PEOPLE_ROOT}/anna --update --from 2013`);

      const info = await client.execJson<CameraInfo>(`camera-info ${CAMERAS_ROOT}/Canon_EOS_5D_Mark_III`);
      assertEquals(info.owners[0].from, '2013');
      // An omitted end is cleared, which is how an ownership is reopened.
      assertEquals(info.owners[0].to, undefined);

      const peer = await vfs.get<{ relation?: { from?: string; to?: string } }>(ADMIN_ACCESS, `${PEOPLE_ROOT}/anna/cameras/Canon_EOS_5D_Mark_III`, { follow: false });
      assertEquals(peer.attrs.relation?.from, '2013');
      assertEquals(peer.attrs.relation?.to, undefined);
    });

    await t.step('camera-remove-owner takes both halves with it', async () => {
      await cmd.shouldSucceed(`camera-remove-owner ${CAMERAS_ROOT}/Canon_EOS_5D_Mark_III anna`);

      const info = await client.execJson<CameraInfo>(`camera-info ${CAMERAS_ROOT}/Canon_EOS_5D_Mark_III`);
      assertEquals(info.owners.length, 0);
      assertEquals(await vfs.exists(ADMIN_ACCESS, `${PEOPLE_ROOT}/anna/cameras/Canon_EOS_5D_Mark_III`), false);
    });

    await t.step('camera-scan proposes only the cameras nothing matches', async () => {
      await media('/shots/a.jpg', { deviceSerialNumber: 'SER-1', deviceinfo: { make: 'Canon', model: 'Canon EOS 5D Mark III' } });
      await media('/shots/b.jpg', { deviceinfo: { make: 'Apple', model: 'iPhone 12' } });
      await media('/shots/c.jpg', { deviceinfo: { make: 'Apple', model: 'iPhone 12' } });
      await media('/shots/d.jpg', { deviceSerialNumber: 'SER-2', deviceinfo: { make: 'Nikon', model: 'D70' } });

      const scan = await client.execJson<ScanResult>('camera-scan');
      const names = scan.proposals.map((proposal) => proposal.suggestedName).sort();

      // SER-1 is registered, so its file is matched rather than proposed.
      assertEquals(names, ['Apple iPhone 12', 'Nikon D70']);
      assertEquals(scan.matched, 1);
      assertEquals(scan.proposals.find((p) => p.suggestedName === 'Apple iPhone 12')?.files, 2);
      assertEquals(scan.proposals.find((p) => p.suggestedName === 'Nikon D70')?.serialNumber, 'SER-2');
      assertEquals(scan.truncated, false);

      // One serial is within the limit, but two proposals are not: the answer says it was cut short.
      const one = await client.execJson<ScanResult>('camera-scan --limit 1');
      assertEquals(one.proposals.length, 1);
      assertEquals(one.truncated, true);
    });

    await t.step('camera-scan --within lists what no camera is linked to in a folder: unregistered cameras, and files that name none by folder and source', async () => {
      const inbox = '/inbox/box';
      const takeout = `${inbox}/Takeout/Google Photos`;
      await client.exec(`mkdir -p ${inbox}/WhatsApp ${inbox}/trip '${takeout}/Scanned slides'`);
      const read = { indexedAt: '2020-01-01T00:00:00Z', interpretedAt: '2020-01-01T00:00:01Z' };
      const file = async (path: string, exif: Record<string, unknown>, attrs: Record<string, unknown> = {}) => {
        await media(path, exif);
        await vfs.update(ADMIN_ACCESS, path, { attrs: { ...read, ...attrs } });
      };
      await file(`${inbox}/trip/a.jpg`, { deviceinfo: { make: 'Exempel', model: 'Zoom 3' } });
      await file(`${inbox}/trip/b.jpg`, { deviceinfo: { make: 'Exempel', model: 'Zoom 3' } });
      await file(`${inbox}/trip/c.jpg`, { deviceSerialNumber: 'SER-1' });
      await file(`${inbox}/trip/d.jpg`, {});
      // Half a fingerprint can match no camera, so it names none.
      await file(`${inbox}/trip/e.jpg`, { deviceinfo: { make: 'Exempel' } });
      await file(`${inbox}/trip/IMG-20190614-WA0001.jpg`, {});
      await file(`${inbox}/WhatsApp/f.jpg`, {});
      // In a Google Photos export, whatever the names of the album and the file say.
      await file(`${takeout}/Scanned slides/h.jpg`, {});
      await file(`${takeout}/Scanned slides/IMG-20190614-WA0002.jpg`, {});
      await file(`${inbox}/trip/Screenshot_20190614.png`, {}, { mimetype: 'image/png' });
      await file(`${inbox}/trip/g.mp3`, {}, { mimetype: 'audio/mpeg' });
      await file(`${inbox}/trip/linked.jpg`, {}, { cameraPath: `${CAMERAS_ROOT}/Canon_EOS_5D_Mark_III` });
      await file(`${inbox}/trip/none.jpg`, {}, { cameraManual: true });
      await file(`${inbox}/trip/aside.jpg`, {}, { cameraDismissed: true });
      // Read and not interpreted yet: its camera is not looked for so far.
      await file(`${inbox}/trip/later.jpg`, {}, { interpretedAt: null, takenAtUtc: null });

      const scan = await client.execJson<FolderScanResult>(`camera-scan --within ${inbox}`);
      assertEquals(scan.proposals.map(({ suggestedName, files, paths }) => ({ suggestedName, files, paths })), [
        { suggestedName: 'Exempel Zoom 3', files: 2, paths: [`${inbox}/trip/a.jpg`, `${inbox}/trip/b.jpg`] },
      ]);
      assertEquals(scan.unnamed, [
        { folder: `${takeout}/Scanned slides`, source: 'scans', takeout: true, paths: [`${takeout}/Scanned slides/h.jpg`] },
        { folder: `${takeout}/Scanned slides`, source: 'messaging', takeout: true, paths: [`${takeout}/Scanned slides/IMG-20190614-WA0002.jpg`] },
        { folder: `${inbox}/trip`, paths: [`${inbox}/trip/d.jpg`, `${inbox}/trip/e.jpg`] },
        { folder: `${inbox}/trip`, source: 'messaging', paths: [`${inbox}/trip/IMG-20190614-WA0001.jpg`] },
        { folder: `${inbox}/WhatsApp`, source: 'messaging', paths: [`${inbox}/WhatsApp/f.jpg`] },
      ]);
      assertEquals(scan.matched, 1);
      await client.exec('rm -r /inbox');
    });

    await t.step('a proposal naming a registered camera points back at it', async () => {
      // The imported-archive case: cameras came across with a name and no
      // make/model, so their files are unmatchable and the fix is to give the
      // camera the fingerprint, not to register a second copy of the camera.
      await cmd.shouldSucceed('camera-create --name "iPhone 12"');

      const scan = await client.execJson<ScanResult>('camera-scan');
      const iphone = scan.proposals.find((proposal) => proposal.model === 'iPhone 12');
      assertEquals(iphone?.existingPath, `${CAMERAS_ROOT}/iPhone_12`);
      // Adopting changes that camera, so the proposal says who may.
      const camera = await vfs.get(ADMIN_ACCESS, `${CAMERAS_ROOT}/iPhone_12`);
      assertEquals(iphone?.existingOwnership, { mode: camera.props.mode, uid: camera.props.uid, gid: camera.props.gid });
    });

    await t.step('giving a camera its fingerprint links the media already carrying it', async () => {
      // Registered without one, the camera matched nothing when its files were indexed.
      assertEquals(await vfs.exists(ADMIN_ACCESS, '/shots/b.jpg/camera'), false);

      // Half a fingerprint matches nothing yet, and is no error.
      const half = await client.execJson<{ relink?: Relink }>(`camera-update ${CAMERAS_ROOT}/iPhone_12 --make Apple`);
      assertEquals(half.relink, undefined);

      const updated = await client.execJson<{ relink: Relink }>(`camera-update ${CAMERAS_ROOT}/iPhone_12 --model "iPhone 12"`);
      assertEquals(updated.relink.linked, 2);

      const attrs = await client.execJson<{ cameraPath: string }>('attrs /shots/b.jpg');
      assertEquals(attrs.cameraPath, `${CAMERAS_ROOT}/iPhone_12`);
      assertEquals(await vfs.exists(ADMIN_ACCESS, '/shots/b.jpg/camera'), true);

      // Re-running claims nothing new — the files it would link, it already did.
      const again = await client.execJson<Relink>(`camera-relink ${CAMERAS_ROOT}/iPhone_12`);
      assertEquals(again.linked, 0);
      assertEquals(again.skipped, 2);

      // A file another camera owns is left alone, and taken only with `--force`.
      await vfs.update(ADMIN_ACCESS, '/shots/b.jpg', { attrs: { cameraPath: `${CAMERAS_ROOT}/Other` } });
      const owned = await client.execJson<Relink>(`camera-relink ${CAMERAS_ROOT}/iPhone_12`);
      assertEquals([owned.linked, owned.skipped], [0, 2]);
      const forced = await client.execJson<Relink>(`camera-relink ${CAMERAS_ROOT}/iPhone_12 --force`);
      assertEquals([forced.linked, forced.skipped], [1, 1]);
      assertEquals((await client.execJson<{ cameraPath: string }>('attrs /shots/b.jpg')).cameraPath, `${CAMERAS_ROOT}/iPhone_12`);
    });

    await t.step('digitizer flag clears and restores derived dates without touching a manual override', async () => {
      await media('/shots/scan.jpg', {
        deviceinfo: { make: 'HP', model: 'ScanJet 3500' },
        when: {
          device: { year: '2024', month: '05', day: '01', hour: '11', minute: '37', second: '34' },
        },
      });
      // The hand-typed source, not a derived attr: `whenManual` is what outranks the camera
      // date, and the point of this step is that suppressing the scanner's clock never touches it.
      await vfs.update(ADMIN_ACCESS, '/shots/scan.jpg', { attrs: { whenManual: '1983-12-24T10:00:00' } });
      const created = await client.execJson<{ relink: Relink }>(
        'camera-create --name "HP ScanJet 3500" --make HP --model "ScanJet 3500" --digitizer',
      );
      assertEquals(created.relink.linked, 1);
      assertEquals(created.relink.retimed, 1);
      // The manual time wins over the scanner's clock either way, so `takenAt` stays on it and
      // only the *source* moves — which is the whole reason `takenAtSource` is carried.
      let attrs = await client.execJson<Times>('attrs /shots/scan.jpg');
      assertEquals(attrs.takenAt, '1983-12-24T10:00:00');
      assertEquals(attrs.takenAtSource, 'manual');
      assertEquals(attrs.whenManual, '1983-12-24T10:00:00');

      // With the override taken away, the digitizer flag is what decides. The date comes from
      // normalized metadata/exif.when; no exiftool rerun is involved.
      await vfs.update(ADMIN_ACCESS, '/shots/scan.jpg', { attrs: { whenManual: null } });
      await cmd.shouldSucceed(`camera-relink ${CAMERAS_ROOT}/HP_ScanJet_3500 --reapply`);
      attrs = await client.execJson<Times>('attrs /shots/scan.jpg');
      assertEquals(attrs.takenAt, undefined, "a scanner's clock is when it scanned, not when the photograph was taken");

      const restored = await client.execJson<{ relink: Relink }>(`camera-update ${CAMERAS_ROOT}/HP_ScanJet_3500 --clear digitizer`);
      assertEquals(restored.relink.retimed, 1);
      attrs = await client.execJson<Times>('attrs /shots/scan.jpg');
      assertEquals(attrs.takenAt, '2024-05-01T11:37:34');
      assertEquals(attrs.takenAtSource, 'camera');
      assertEquals(attrs.digitized, undefined, 'a file of a camera that is no digitizer is no scan');

      const suppressed = await client.execJson<{ relink: Relink }>(`camera-update ${CAMERAS_ROOT}/HP_ScanJet_3500 --digitizer`);
      assertEquals(suppressed.relink.retimed, 1);
      attrs = await client.execJson<Times>('attrs /shots/scan.jpg');
      assertEquals(attrs.takenAt, undefined);
      assertEquals(attrs.digitized, true, "a digitizer's file is a scan");

      // The link remains a camera-page membership even after the scanner's
      // false capture date is correctly suppressed.
      const visible = await client.execJson<{ results: { path: string }[]; cursor: string | null }>(
        `search --subject camera:${CAMERAS_ROOT}/HP_ScanJet_3500`,
      );
      assertEquals(visible.results.map((hit) => hit.path), ['/shots/scan.jpg']);
      const facets = await client.execJson<{ total: number; years: { year: number; count: number }[] }>(
        `search --subject camera:${CAMERAS_ROOT}/HP_ScanJet_3500 --facets`,
      );
      assertEquals(facets.total, 1);
      assertEquals(facets.years, []);
    });

    await t.step('a clock offset re-dates the linked files from its date on, and camera-info reports it', async () => {
      const exif = (iso: string) => {
        const [[year, month, day], [hour, minute, second]] = iso.split('T').map((half) => half.split(/[-:]/));
        return { deviceinfo: { make: 'OLYMPUS', model: 'mju 700' }, when: { device: { year, month, day, hour, minute, second } } };
      };
      await media('/shots/ahead.jpg', exif('2017-07-26T14:00:00'));
      await media('/shots/right.jpg', exif('2017-08-10T10:00:00'));
      const camera = `${CAMERAS_ROOT}/Olympus_Mju_700`;
      await cmd.shouldSucceed('camera-create --name "Olympus mju 700" --make OLYMPUS --model "mju 700" --timezone Europe/Stockholm');
      assertEquals((await client.execJson<Times>('attrs /shots/ahead.jpg')).takenAt, '2017-07-26T14:00:00+02:00');

      const ahead = await client.execJson<{ relink: Relink }>(`camera-update ${camera} --clock-offset=+23h2m`);
      assertEquals(ahead.relink.retimed, 2);
      const right = await client.execJson<{ relink: Relink }>(`camera-update ${camera} --clock-offset=0 --clock-from=2017-08`);
      assertEquals(right.relink.retimed, 1);
      let attrs = await client.execJson<Times>('attrs /shots/ahead.jpg');
      assertEquals([attrs.takenAt, attrs.takenAtUtc, attrs.takenAtSource], ['2017-07-25T14:58:00+02:00', '2017-07-25T12:58:00Z', 'camera']);
      attrs = await client.execJson<Times>('attrs /shots/right.jpg');
      assertEquals(attrs.takenAt, '2017-08-10T10:00:00+02:00');

      const info = await client.execJson<{ clockOffsets?: { seconds: number; from?: string }[] }>(`camera-info ${camera}`);
      assertEquals(info.clockOffsets, [{ seconds: 23 * 3600 + 120 }, { seconds: 0, from: '2017-08-01' }]);

      await cmd.shouldFailWith(`camera-update ${camera} --clock-offset=soon`, '--clock-offset takes');
      await cmd.shouldFailWith(`camera-update ${camera} --clock-from=2017`, '--clock-from needs --clock-offset');
      await cmd.shouldFailWith(`camera-update ${camera} --clock-offset=1h --clock-from=someday`, '--clock-from takes a date');
    });

    await t.step('a relinked camera is then findable by search --camera', async () => {
      const found = await client.execJson<{ results: { path: string }[] }>(`search --subject camera:${CAMERAS_ROOT}/iPhone_12`);
      assertEquals(found.results.map((hit) => hit.path).sort(), ['/shots/b.jpg', '/shots/c.jpg']);
    });

    await t.step('registering a scanned camera links the media it took', async () => {
      // What the cameras page does with a proposal: camera-create with the fingerprint the scan
      // found. The file was indexed before the camera was registered.
      const created = await client.execJson<{ path: string; relink: Relink }>('camera-create --name "Nikon D70" --make Nikon --model D70 --serial SER-2');
      assertEquals(created.relink.linked, 1);

      const attrs = await client.execJson<{ cameraPath: string }>('attrs /shots/d.jpg');
      assertEquals(attrs.cameraPath, created.path);
      assertEquals(await vfs.exists(ADMIN_ACCESS, '/shots/d.jpg/camera'), true);
    });

    await t.step('camera-relink refuses a camera with nothing to match on', async () => {
      await cmd.shouldSucceed('camera-create --name "No Fingerprint"');
      await cmd.shouldFail(`camera-relink ${CAMERAS_ROOT}/No_Fingerprint`);
    });

    await t.step('camera-relink --all sweeps the registry and passes over what it cannot key on', async () => {
      // The camera was registered all along but this file was never linked; from the file side
      // that looks like a link that matched nothing, so only a sweep from the registry finds it.
      const before = await client.execJson<{ cameraPath?: string }>('attrs /shots/a.jpg');
      assertEquals(before.cameraPath, undefined);

      const swept = await client.execJson<RelinkAll>('camera-relink --all');

      assertEquals(swept.linked, 1);
      assertEquals(swept.cameras.find((d) => d.camera === `${CAMERAS_ROOT}/Canon_EOS_5D_Mark_III`)?.linked, 1);
      // No_Fingerprint has neither a serial nor a make+model pair. On its own it is an error;
      // in a sweep it is one camera passed over, and must not fail the pass for the others.
      assertEquals(swept.unmatchable, 1);
      assertEquals(swept.failed, 0);

      const after = await client.execJson<{ cameraPath: string }>('attrs /shots/a.jpg');
      assertEquals(after.cameraPath, `${CAMERAS_ROOT}/Canon_EOS_5D_Mark_III`);
      assertEquals(await vfs.exists(ADMIN_ACCESS, '/shots/a.jpg/camera'), true);

      // Nothing left to claim the second time round.
      assertEquals((await client.execJson<RelinkAll>('camera-relink --all')).linked, 0);
      // A sweep is over the whole registry by definition, so naming one camera as well is a
      // contradiction rather than a narrowing.
      await cmd.shouldFail(`camera-relink --all ${CAMERAS_ROOT}/iPhone_12`);
    });

    await t.step('camera-relink links what ingest would: a serial no camera has falls to the make and model', async () => {
      // A second body of the same model line, whose serial is registered to nothing.
      await media('/shots/e.jpg', { deviceSerialNumber: 'SER-9', deviceinfo: { make: 'Apple', model: 'iPhone 12' } });
      // A serial that is registered wins over the make and model, as at ingest.
      await media('/shots/f.jpg', { deviceSerialNumber: 'SER-2', deviceinfo: { make: 'Apple', model: 'iPhone 12' } });

      const relinked = await client.execJson<Relink>(`camera-relink ${CAMERAS_ROOT}/iPhone_12`);
      assertEquals(relinked.linked, 1);
      assertEquals((await client.execJson<{ cameraPath: string }>('attrs /shots/e.jpg')).cameraPath, `${CAMERAS_ROOT}/iPhone_12`);
      assertEquals((await client.execJson<{ cameraPath?: string }>('attrs /shots/f.jpg')).cameraPath, undefined);

      const nikon = await client.execJson<Relink>(`camera-relink ${CAMERAS_ROOT}/Nikon_D70`);
      assertEquals(nikon.linked, 1);
      assertEquals((await client.execJson<{ cameraPath: string }>('attrs /shots/f.jpg')).cameraPath, `${CAMERAS_ROOT}/Nikon_D70`);

      // A camera with a serial takes its model line's files whose serial no camera has, as camera-match gives them to it.
      await media('/shots/g.jpg', { deviceSerialNumber: 'SER-8', deviceinfo: { make: 'Nikon', model: 'D70' } });
      assertEquals((await client.execJson<{ path: string }>('camera-match --serial SER-8 --make Nikon --model D70')).path, `${CAMERAS_ROOT}/Nikon_D70`);
      assertEquals((await client.execJson<Relink>(`camera-relink ${CAMERAS_ROOT}/Nikon_D70`)).linked, 1);
      assertEquals((await client.execJson<{ cameraPath: string }>('attrs /shots/g.jpg')).cameraPath, `${CAMERAS_ROOT}/Nikon_D70`);
    });
    await t.step("camera-update takes no travel kind: how something travels is its track's", async () => {
      await cmd.shouldFail(`camera-update ${CAMERAS_ROOT}/Canon_EOS_5D_Mark_III --kind boat`);
    });

    await t.step("track-home lists a track's own home bases, and the homes of its cameras' owners while it has none", async () => {
      const boat = `${CAMERAS_ROOT}/Exempelbaten`;
      const track = positionOf('exempelbaten');
      await cmd.shouldSucceed(mkTracker('exempelbaten', 'Exempelbaten'));
      await cmd.shouldSucceed('camera-create --name Exempelbaten');
      await cmd.shouldSucceed(`mkdir -p ${LOCATIONS_ROOT}`);
      await cmd.shouldSucceed(`mknode -t location ${LOCATIONS_ROOT}/hamnen --as name=Hamnen`);
      await cmd.shouldSucceed(`position-set ${LOCATIONS_ROOT}/hamnen/position --lat=57.5 --lng=11.9`);
      await cmd.shouldSucceed(`mknode -t location ${LOCATIONS_ROOT}/huset --as name=Huset`);
      await cmd.shouldSucceed(`mknode -t location ${LOCATIONS_ROOT}/torpet --as name=Torpet`);
      await cmd.shouldSucceed(`person-create ${PEOPLE_ROOT}/berit --name Berit`);
      await cmd.shouldSucceed(`camera-set-owner ${boat} ${PEOPLE_ROOT}/berit --from 2010 --to 2020`);
      await cmd.shouldSucceed(`person-set-home ${PEOPLE_ROOT}/berit ${LOCATIONS_ROOT}/huset --from 2005`);
      await cmd.shouldSucceed(`person-set-home ${PEOPLE_ROOT}/berit ${LOCATIONS_ROOT}/torpet --from 1990 --to 2000`);

      // No camera is linked to the track's device yet: it has no homes.
      assertEquals((await client.execJson<TrackHomes>(`track-home ${track}`)).homes, []);

      // Only the residence that overlaps the ownership counts, and only for the overlap.
      await cmd.shouldSucceed(`camera-device ${boat} exempelbaten`);
      let homes = await client.execJson<TrackHomes>(`track-home ${track}`);
      assertEquals(homes.track, track);
      assertEquals(homes.homes.map((home) => [home.source, home.name, home.from, home.to]), [['owner', 'Huset', '2010', '2020']]);
      assertEquals(homes.homes[0].owner, `${PEOPLE_ROOT}/berit`);

      assertEquals(await client.execJson('track-home exempelbaten --add hamnen'), { ok: true });
      await cmd.shouldSucceed(`track-home ${track} --add ${LOCATIONS_ROOT}/hamnen`);
      homes = await client.execJson<TrackHomes>('track-home Exempelbaten');
      assertEquals(homes.homes.map((home) => [home.source, home.name, home.lat, home.lng]), [['track', 'Hamnen', 57.5, 11.9]]);
      assertEquals((await client.execJson<{ softlink: string }>(`props -L ${track}/homes/hamnen`)).softlink, `${LOCATIONS_ROOT}/hamnen`);

      // A person is no place to come home to.
      await cmd.shouldFail(`track-home ${track} --add ${PEOPLE_ROOT}/berit`);
      await cmd.shouldFail(`track-home ${track} --remove huset`);

      await cmd.shouldSucceed(`track-home ${track} --remove hamnen`);
      assertEquals(await vfs.exists(ADMIN_ACCESS, `${track}/homes`), false);
      homes = await client.execJson<TrackHomes>(`track-home ${track}`);
      assertEquals(homes.homes.map((home) => home.source), ['owner']);
    });
  } finally {
    client.close();
    await testCtx.teardown();
  }
});
