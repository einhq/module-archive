/**
 * Camera RAWs in a staging area (`@archive/media/raw-pairs`, run by `duplicates --record`): a RAW goes under the
 * picture developed from it whatever that is called and whichever came first, and is a look-alike of none. A burst's
 * other frames, another camera's picture and one only alike to it are left alone, an album keeps the RAW it
 * shows until its picture is there too, and nothing goes where the owner of the staging area cannot see it.
 */
import { ALBUMS_ROOT } from '@archive/paths';
import type { DuplicateFinding, DuplicatePage, DuplicatesRecorded, RawFileSort } from '@archive/media/api';
import type { LookAlikeRepairAnswer } from '@archive/staging/api';
import { assertEquals } from '@std/assert';
import { basename, dirname } from '@std/path';
import { ADMIN_ACCESS, createTestContext, testCommands } from '@ein/testing';
import { makeGroup } from './decisions-fixture.ts';

const fileRoot = await Deno.makeTempDir({ prefix: 'ein-staged-raw-' });
const testCtx = createTestContext({ modules: ['archive'], fileRoot });

const INBOX = '/home/admin/staging/files/inbox';
const GROUPS = '/home/admin/staging/albums/inbox';
const ANNA_INBOX = '/home/anna/staging/files/inbox';
const [LAKE, PRIVATE] = [`${ALBUMS_ROOT}/lake`, `${ALBUMS_ROOT}/private`];
const CR2 = 'image/x-canon-cr2';
const SMALL = { width: 810, height: 540, size: 42_000 };

let checksum = 0;

Deno.test({ name: 'staged camera RAWs', sanitizeResources: false, sanitizeOps: false }, async (t) => {
  const { vfs } = await testCtx.setup();
  const client = await testCtx.server.createShellClient();
  const cmd = testCommands(client);
  const nodeAt = (path: string) => vfs.get<Record<string, unknown>>(ADMIN_ACCESS, path, { follow: false });
  const exists = (path: string) => vfs.exists(ADMIN_ACCESS, path);
  const kindOf = async (path: string) => ((await nodeAt(path)).attrs.duplicate as DuplicateFinding | undefined)?.kind;
  const record = (...paths: string[]) => client.execJson<DuplicatesRecorded>(`duplicates --record ${paths.join(' ')}`);

  /** An invented photo at `path`, taken in second `second` at `fraction` of it by `model`, all of them alike: undated without `second`. */
  const photo = async (
    path: string,
    { second, fraction, model = 'Camera A', ...attrs }: Record<string, unknown> & { second?: number; fraction?: string; model?: string } = {},
  ) => {
    const time = second === undefined ? undefined : `2021-07-04T12:15:${String(second).padStart(2, '0')}`;
    await cmd.shouldSucceed(`mkdir -p ${dirname(path)}`);
    const { uid, gid } = (await nodeAt(path.startsWith('/home/anna/') ? '/home/anna' : '/home/admin')).props;
    const owner = { uid, gid };
    await vfs.createTree(ADMIN_ACCESS, dirname(path), [{
      type: 'file',
      name: basename(path),
      props: { ...owner, mode: 0o644 },
      attrs: {
        mimetype: path.endsWith('.CR2') ? CR2 : 'image/jpeg',
        size: 2_000_000,
        sha256: (++checksum).toString(16).padStart(64, '0'),
        width: 5616,
        height: 3744,
        fingerprintedAt: '2026-01-01T00:00:00Z',
        ...(time ? { takenAt: time, takenAtUtc: `${time}Z`, takenAtSource: 'camera' } : {}),
        ...attrs,
      },
      children: [{
        type: 'directory',
        name: 'metadata',
        props: { ...owner, mode: 0o755 },
        attrs: {},
        children: [
          { type: 'exif', name: 'exif', attrs: { when: {}, raw: { Model: model, ...(fraction ? { SubSecTimeOriginal: fraction } : {}) } } },
          { type: 'embedding', name: 'sscd-image', attrs: { embeddingType: 'sscd-image', capacity: 3 } },
        ],
      }],
    }]);
    const print = await vfs.open(ADMIN_ACCESS, `${path}/metadata/sscd-image`, { mode: 'w' });
    await print.write(new TextEncoder().encode('[1,0,0]'));
    await print.close();
    return path;
  };
  /** Whether the RAW at `raw` is filed under `picture` as a version of it, with no finding of its own. */
  const isUnder = async (raw: string, picture: string) => {
    const at = `${picture}/versions/${basename(raw)}`;
    if (await exists(raw) || !(await exists(at))) return false;
    const { attrs } = await nodeAt(at);
    return attrs.sourceId === (await nodeAt(picture)).id && attrs.frozen === true && attrs.duplicate === undefined;
  };

  try {
    await cmd.shouldSucceed('staging init && user-create anna --uid 3400 && user-passwd anna --new-password secret1 && staging init --user anna');
    await cmd.shouldSucceed(`mkdir -p ${ALBUMS_ROOT} && mknode -t album ${LAKE} && mknode -t album ${PRIVATE} && chmod 755 ${ALBUMS_ROOT} ${LAKE} && chmod 700 ${PRIVATE}`);

    await t.step('a RAW and a small undated picture alike to it are no look-alikes, and a finding of an older release that says so goes', async () => {
      const raw = await photo(`${LAKE}/IMG_2068.CR2`, { second: 1, fraction: '21' });
      const staged = await photo(`${INBOX}/received/2021-07-11.jpg`, SMALL);
      await record(staged, raw);
      assertEquals([await kindOf(staged), await exists(raw), await exists(staged)], [undefined, true, true]);

      const { sha256 } = (await nodeAt(staged)).attrs as { sha256: string };
      const peers = [{ id: (await nodeAt(raw)).id, method: 'sscd', score: 1 }];
      await vfs.update(ADMIN_ACCESS, staged, { attrs: { duplicate: { inbox: 'admin', sha256, at: '2026-01-02T00:00:00Z', kind: 'near', where: 'library', peers } } });
      assertEquals((await client.execJson<LookAlikeRepairAnswer>('look-alike-repair --apply')).changed, 1);
      assertEquals([await kindOf(staged), await exists(raw)], [undefined, true]);
      // Alike to every other picture here, being undated.
      await cmd.shouldSucceed(`rm -r ${staged}`);
    });

    await t.step('a picture developed under another name takes its RAW, whichever of the two came first', async () => {
      const first = await photo(`${INBOX}/raw/IMG_0010.CR2`, { second: 10, fraction: '48' });
      assertEquals((await record(first)).skipped, []);
      const developed = await photo(`${INBOX}/web/Sunset.jpg`, { second: 10, fraction: '48' });
      const { uid, gid } = (await nodeAt(developed)).props;
      await makeGroup(vfs, `${GROUPS}/trip`, 'Trip', [first, developed], { uid, gid });
      assertEquals((await record(developed)).recorded, 2);
      assertEquals([await isUnder(first, developed), await kindOf(developed)], [true, undefined]);
      await cmd.shouldSucceed('staging organize inbox');
      assertEquals((await client.execJson<DuplicatePage>('staging duplicates inbox --near')).sets, []);
      const grouped = await vfs.query(ADMIN_ACCESS, { within: GROUPS, types: ['softlink'], limit: 100 });
      assertEquals(grouped.filter((link) => link.node.props.softlink?.includes('IMG_0010')), [], 'no suggested group shows the RAW');

      const picture = await photo(`${INBOX}/web/Dawn.jpg`, { second: 11, fraction: '05' });
      const later = await photo(`${INBOX}/raw/IMG_0011.CR2`, { second: 11, fraction: '05' });
      await record(picture, later);
      assertEquals(await isUnder(later, picture), true);
    });

    await t.step('of two pictures of its capture the larger takes it', async () => {
      const raw = await photo(`${INBOX}/sizes/IMG_0012.CR2`, { second: 12, fraction: '30' });
      const small = await photo(`${INBOX}/sizes/a.jpg`, { second: 12, fraction: '30', ...SMALL });
      const full = await photo(`${INBOX}/sizes/b.jpg`, { second: 12, fraction: '30' });
      await record(small, full, raw);
      assertEquals([await isUnder(raw, full), await kindOf(small)], [true, 'near']);
    });

    await t.step("another frame of a burst, a fraction that says nothing and another camera's picture leave it alone", async () => {
      const cases: [number, string, string, string][] = [[20, '21', '48', 'Camera A'], [21, '00', '00', 'Camera A'], [22, '21', '21', 'Camera B']];
      for (const [second, own, theirs, model] of cases) {
        const raw = await photo(`${INBOX}/burst/IMG_00${second}.CR2`, { second, fraction: own });
        const other = await photo(`${INBOX}/burst/other-${second}.jpg`, { second, fraction: theirs, model });
        await record(raw, other);
        assertEquals([await exists(raw), await exists(`${other}/versions`), await kindOf(raw), await kindOf(other)], [true, false, undefined, undefined]);
      }
    });

    await t.step('a RAW an album shows stays there while its picture is staged or in another album, and goes under it once that is beside it', async () => {
      const raw = await photo(`${LAKE}/IMG_0030.CR2`, { second: 30, fraction: '77' });
      const staged = await photo(`${INBOX}/later/Pier.jpg`, { second: 30, fraction: '77' });
      await record(staged);
      assertEquals((await client.execJson<RawFileSort>(`raw --sort ${raw}`)).action, 'left');
      assertEquals([await exists(raw), await kindOf(staged)], [true, undefined]);

      await cmd.shouldSucceed(`mv ${staged} ${PRIVATE}/Pier.jpg`);
      await record(`${PRIVATE}/Pier.jpg`, raw);
      assertEquals(await exists(raw), true);

      await cmd.shouldSucceed(`mv ${PRIVATE}/Pier.jpg ${LAKE}/Pier.jpg`);
      await record(`${LAKE}/Pier.jpg`);
      assertEquals(await isUnder(raw, `${LAKE}/Pier.jpg`), true);
    });

    await t.step('a staged RAW goes under a library picture its owner sees, and stays when they do not', async () => {
      const seen = await photo(`${LAKE}/Boat.jpg`, { second: 40, fraction: '12' });
      const unseen = await photo(`${PRIVATE}/Island.jpg`, { second: 41, fraction: '12' });
      const [boat, island] = [
        await photo(`${ANNA_INBOX}/IMG_0040.CR2`, { second: 40, fraction: '12' }),
        await photo(`${ANNA_INBOX}/IMG_0041.CR2`, { second: 41, fraction: '12' }),
      ];
      await record(boat, island);
      assertEquals([await isUnder(boat, seen), await exists(island), await exists(`${unseen}/versions`)], [true, true, false]);
    });

    await t.step('a staged copy of a RAW is no copy once that is filed, and takes its place when it is read', async () => {
      const raw = await photo(`${INBOX}/twice/IMG_0050.CR2`, { second: 50, fraction: '66' });
      const copy = await photo(`${INBOX}/twice/again/IMG_0050.CR2`, { second: 50, fraction: '66', sha256: (await nodeAt(raw)).attrs.sha256 });
      await record(raw, copy);
      assertEquals(await kindOf(copy), 'exact');
      const picture = await photo(`${INBOX}/twice/Reef.jpg`, { second: 50, fraction: '66' });
      await record(picture);
      assertEquals([await isUnder(raw, picture), await exists(copy)], [true, false]);
    });

    await t.step('a name alone pairs a RAW with a picture, not with a video or a sidecar', async () => {
      const raw = await photo(`${INBOX}/names/IMG_0060.CR2`);
      await cmd.shouldSucceed(
        `mknode -t file ${INBOX}/names/IMG_0060.MOV --as mimetype=video/quicktime && mknode -t file ${INBOX}/names/IMG_0060.xmp --as mimetype=application/rdf+xml`,
      );
      assertEquals((await client.execJson<RawFileSort>(`raw --sort ${raw}`)).action, 'left');
      const picture = await photo(`${INBOX}/names/IMG_0060.JPG`);
      assertEquals((await client.execJson<RawFileSort>(`raw --sort ${raw}`)).action, 'sorted');
      assertEquals(await isUnder(raw, picture), true);
    });
  } finally {
    client.close();
    await testCtx.teardown();
    await Deno.remove(fileRoot, { recursive: true }).catch(() => {});
  }
});
