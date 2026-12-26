/**
 * A person's merge, split or new group lasts when the photos it names leave the category, through an
 * incremental run and a full build: one half of a split filed, the photo at the cut discarded and
 * gone for good, a new group filed, the first photo of a merge filed. An edit recorded by ids alone,
 * as older versions did, lasts too, by what the last run saw or by the photo where it is now. The
 * photos are invented.
 */
import type { OrganizeResult, StagingEditResult, StagingOrganizeReport } from '@archive/staging/api';
import { type AutoAlbumMeta, COVER_LINK_NAME } from '@archive/staging/auto-album';
import { assertEquals } from '@std/assert';
import { ADMIN_ACCESS, createTestContext, type ShellClient, testCommands } from '@ein/testing';

const testCtx = createTestContext({ modules: ['archive'] });

const BATCH = '/home/admin/staging/files/inbox/upload-2019-06-14';
const GROUPS = '/home/admin/staging/albums/inbox';
const JOURNAL = '/home/admin/staging/journal';
const HOUR = 3_600_000;

Deno.test({ name: 'grouping edits outlast the photos they name', sanitizeResources: false, sanitizeOps: false }, async (t) => {
  const { vfs } = await testCtx.setup();
  const client: ShellClient = await testCtx.server.createShellClient();
  const cmd = testCommands(client);
  const organize = async (flags = ''): Promise<OrganizeResult> => {
    const [result] = (await client.execJson<StagingOrganizeReport>(`staging organize inbox --user admin ${flags}`)).results;
    assertEquals(result.error, undefined);
    return result;
  };
  const edit = (line: string) => client.execJson<StagingEditResult>(`staging ${line}`);
  /** Thirty-six photos, twelve on each of three days four days apart from `day` on, merged into one group. */
  const merged = async (name: string, day: string): Promise<{ files: string[]; whole: string; journal: string }> => {
    const home = await vfs.get(ADMIN_ACCESS, '/home/admin');
    const start = Date.parse(`${day}T10:00:00Z`);
    await vfs.createTree(
      ADMIN_ACCESS,
      BATCH,
      Array.from({ length: 36 }, (_, i) => {
        const at = new Date(start + Math.floor(i / 12) * 96 * HOUR + (i % 12) * HOUR / 6).toISOString().replace('.000Z', 'Z');
        return {
          type: 'file',
          name: `${name}-${String(i).padStart(2, '0')}.jpg`,
          props: { uid: home.props.uid, gid: home.props.gid, mode: 0o640 },
          attrs: {
            mimetype: 'image/jpeg',
            size: 1000,
            takenAt: at.replace('Z', ''),
            takenAtUtc: at,
            indexedAt: '2026-10-18T00:00:00Z',
            facesAt: '2026-10-18T00:00:00Z',
          },
        };
      }),
    );
    const files = Array.from({ length: 36 }, (_, i) => `${BATCH}/${name}-${String(i).padStart(2, '0')}.jpg`);
    await organize();
    const days: string[] = [];
    for (const day of [0, 12, 24]) days.push((await edit(`regroup --new ${files.slice(day, day + 12).join(' ')}`)).groupsCreated[0].split('/').pop()!);
    const { journal } = await edit(`merge ${days.join(' ')}`);
    assertEquals((await groupsOf(name)).map(([, size]) => size), [36]);
    return { files, whole: (await holderOf(files[0]))!, journal: journal! };
  };
  const members = async (slug: string): Promise<string[]> =>
    (await vfs.children(ADMIN_ACCESS, `${GROUPS}/${slug}`, { follow: false })).filter((link) => link.name !== COVER_LINK_NAME).map((link) => link.node.props.softlink!);
  const albums = async () => (await vfs.children<{ autoAlbum?: AutoAlbumMeta }>(ADMIN_ACCESS, GROUPS)).filter((entry) => entry.node.type === 'album');
  const holderOf = async (file: string): Promise<string | undefined> => {
    for (const album of await albums()) if ((await members(album.name)).includes(file)) return album.name;
  };
  /** The kind and size of the groups holding the photos `name`, in time order. */
  const groupsOf = async (name: string): Promise<[string, number][]> => {
    const found: [string, string, number][] = [];
    for (const album of await albums()) {
      const own = (await members(album.name)).filter((file) => file.startsWith(`${BATCH}/${name}-`)).sort();
      if (own.length > 0) found.push([own[0], album.node.attrs.autoAlbum!.kind!, own.length]);
    }
    return found.sort(([a], [b]) => a.localeCompare(b)).map(([, kind, size]) => [kind, size]);
  };
  /** An incremental run leaves the photos `name` in `expected`, and a full build changes nothing. */
  const lasts = async (name: string, expected: [string, number][]) => {
    assertEquals((await organize()).mode, 'incremental');
    assertEquals(await groupsOf(name), expected);
    const full = await organize('--full');
    assertEquals([full.created, full.updated, full.removed], [0, 0, 0]);
    assertEquals(await groupsOf(name), expected);
  };
  /** The edit of the entry `id` as archive 0.22.19 recorded it: by ids alone. */
  const byIdsAlone = async (id: string) => {
    const node = await vfs.get<{ stagingEdit: Record<string, unknown> }>(ADMIN_ACCESS, `${JOURNAL}/${id}`);
    const { times: _t, sides: _s, ...rest } = node.attrs.stagingEdit;
    await vfs.update(ADMIN_ACCESS, `${JOURNAL}/${id}`, { attrs: { stagingEdit: rest } });
  };
  /** The checkpoint as archive 0.22.19 wrote it: without when the photos of the edits were taken. */
  const olderCheckpoint = async () => {
    const path = `${GROUPS}/.organizer`;
    const { editTimes: _e, ...body } = JSON.parse(await new Response((await vfs.open(ADMIN_ACCESS, path, { mode: 'r' })).readable).text());
    await vfs.rewrite(ADMIN_ACCESS, path, () => JSON.stringify(body));
  };

  try {
    await cmd.shouldSucceed('staging init --user admin');
    await cmd.shouldSucceed(`mkdir -p ${BATCH}`);

    await t.step('the first half of a split is filed: the other stays a group', async () => {
      const { files, whole } = await merged('half', '2017-01-10');
      await edit(`split ${whole} --at ${files[12]}`);
      await organize();
      await cmd.shouldSucceed(`staging promote ${await holderOf(files[0])} --name Half`);
      await lasts('half', [['event', 24]]);
    });

    await t.step('the first photo of a merge is filed: the others stay one group', async () => {
      const { files } = await merged('first', '2017-04-10');
      await cmd.shouldSucceed(`staging promote ${await holderOf(files[0])} --name First --except ${files.slice(1).map((file) => `"${file}"`).join(' --except ')}`);
      const slug = (await holderOf(files[1]))!;
      if ((await vfs.get<{ autoAlbum: AutoAlbumMeta }>(ADMIN_ACCESS, `${GROUPS}/${slug}`)).attrs.autoAlbum.pinned) await edit(`pin ${slug} --off`);
      await lasts('first', [['event', 35]]);
    });

    await t.step('the photo a cut is after is discarded, and later gone for good: the split stays', async () => {
      const { files, whole } = await merged('edge', '2017-07-10');
      await edit(`split ${whole} --at ${files[12]}`);
      const { id } = await vfs.get(ADMIN_ACCESS, files[11]);
      await cmd.shouldSucceed(`staging discard ${files[11]}`);
      await lasts('edge', [['event', 11], ['event', 24]]);
      await cmd.shouldSucceed('trash empty');
      assertEquals((await vfs.getNodesByIds(ADMIN_ACCESS, [id])).size, 0);
      await lasts('edge', [['event', 11], ['event', 24]]);
    });

    await t.step('a new group is filed before any run: what it was taken out of stays two groups', async () => {
      const { files } = await merged('middle', '2018-01-10');
      const { groupsCreated } = await edit(`regroup --new ${files.slice(14, 17).join(' ')}`);
      await cmd.shouldSucceed(`staging promote ${groupsCreated[0].split('/').pop()} --name Middle`);
      await lasts('middle', [['event', 14], ['event', 19]]);
    });

    await t.step('the photos left of a merge get another year: the one filed goes with them, and what lies between is left alone', async () => {
      const { files } = await merged('clock', '2015-01-10');
      await cmd.shouldSucceed(`staging discard ${files[0]}`);
      await lasts('clock', [['event', 35]]);
      for (const file of files.slice(1)) {
        const { attrs } = await vfs.get<{ takenAt: string; takenAtUtc: string }>(ADMIN_ACCESS, file);
        await vfs.update(ADMIN_ACCESS, file, { attrs: { takenAt: attrs.takenAt.replace('2015', '2019'), takenAtUtc: attrs.takenAtUtc.replace('2015', '2019') } });
      }
      const others = await groupsOf('edge');
      await lasts('clock', [['event', 35]]);
      assertEquals(await groupsOf('edge'), others);
    });

    await t.step('one photo of a merge gets another date: the one that left stays where it was', async () => {
      const { files } = await merged('single', '2014-01-10');
      await cmd.shouldSucceed(`staging discard ${files[0]}`);
      await organize();
      const at = '2014-01-21T11:50:00';
      await vfs.update(ADMIN_ACCESS, files[35], { attrs: { takenAt: at, takenAtUtc: `${at}Z` } });
      await lasts('single', [['event', 35]]);
    });

    await t.step('one of two cameras has its clock put right: the photos of the other stay in the merge', async () => {
      const { files } = await merged('cameras', '2011-01-10');
      await cmd.shouldSucceed(`staging discard ${files[0]}`);
      await organize();
      for (const file of files.filter((_, i) => i % 4 > 1 || i === 35)) {
        const { attrs } = await vfs.get<{ takenAtUtc: string }>(ADMIN_ACCESS, file);
        const at = new Date(Date.parse(attrs.takenAtUtc) + 5 * HOUR).toISOString().slice(0, 19);
        await vfs.update(ADMIN_ACCESS, file, { attrs: { takenAt: at, takenAtUtc: `${at}Z` } });
      }
      await lasts('cameras', [['event', 35]]);
    });

    await t.step('dates put right, then merged, then a photo discarded, with no run between: the merge holds', async () => {
      const { files } = await merged('late', '2012-01-10');
      await organize();
      for (const file of files) {
        const { attrs } = await vfs.get<{ takenAt: string; takenAtUtc: string }>(ADMIN_ACCESS, file);
        await vfs.update(ADMIN_ACCESS, file, { attrs: { takenAt: attrs.takenAt.replace('2012', '2013'), takenAtUtc: attrs.takenAtUtc.replace('2012', '2013') } });
      }
      const whole = (await holderOf(files[0]))!;
      const split = await edit(`split ${whole} --at ${files[12]}`);
      await edit(`merge ${whole} ${split.groupsCreated[0].split('/').pop()}`);
      await cmd.shouldSucceed(`staging discard ${files[0]}`);
      await lasts('late', [['event', 35]]);
    });

    await t.step('edits recorded by ids alone last, those whose photo was filed before the update too', async () => {
      const { files, whole, journal } = await merged('older', '2018-06-10');
      const split = await edit(`split ${whole} --at ${files[12]}`);
      for (const id of [journal, split.journal!]) await byIdsAlone(id);
      await cmd.shouldSucceed(`staging promote ${await holderOf(files[0])} --name Older`);
      await olderCheckpoint();
      const after = await organize();
      assertEquals([after.mode, after.why], ['full', 'first']);
      await lasts('older', [['event', 24]]);
    });
    await t.step('photos moved into a group stay with it when the photo they were put with is made a new group or filed', async () => {
      const { files } = await merged('host', '2016-01-10');
      const guests = await merged('guest', '2016-06-10');
      const host = (await holderOf(files[0]))!;
      const { journal } = await edit(`regroup ${host} ${guests.files[0]} ${guests.files[1]}`);
      const { stagingEdit } = (await vfs.get<{ stagingEdit: { with: string } }>(ADMIN_ACCESS, `${JOURNAL}/${journal}`)).attrs;
      const anchor = (await vfs.resolveIdPaths(ADMIN_ACCESS, [stagingEdit.with])).get(stagingEdit.with)![0];
      assertEquals(anchor, files[0]);
      await organize();
      const together = async (count: number) => {
        const slug = (await holderOf(guests.files[0]))!;
        assertEquals((await members(slug)).filter((file) => guests.files.includes(file)).sort(), guests.files.slice(0, 2));
        assertEquals((await members(slug)).filter((file) => files.includes(file)).length, count);
      };
      await together(36);
      await edit(`regroup --new ${files[0]} ${files[1]}`);
      await lasts('host', [['event', 2], ['event', 34]]);
      await together(34);
      await cmd.shouldSucceed(`staging discard ${files[2]}`);
      await lasts('host', [['event', 2], ['event', 33]]);
      await together(33);
      // What they left, called not a group, is none from then on.
      await edit(`delete ${await holderOf(guests.files[2])}`);
      await lasts('guest', [['event', 2], ['loose', 34]]);
      await together(33);
    });
  } finally {
    client.close();
    await testCtx.teardown();
  }
});
