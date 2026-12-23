/**
 * What a person chose about the stacks of a staging group — made by hand, a front chosen, a photo
 * kept apart — goes with the photos when the organizer moves them to another group: a year's
 * Everyday lane divided into months, an unpinned group divided again, and new photos that change
 * how groups are cut. The photos are invented.
 */
import { MEDIA_STACKS_ATTR, parseAlbumMediaStacks } from '@archive/media/media-stacks';
import type { StagingOrganizeReport } from '@archive/staging/api';
import { type AutoAlbumMeta, COVER_LINK_NAME } from '@archive/staging/auto-album';
import { assert, assertEquals, assertNotEquals } from '@std/assert';
import { ADMIN_ACCESS, createTestContext, type ShellClient, testCommands } from '@ein/testing';
import { makeGroup } from './decisions-fixture.ts';

const testCtx = createTestContext({ modules: ['archive'] });

const CATEGORY = '/home/admin/staging/files/inbox';
const FILES = `${CATEGORY}/upload-2019-06-14`;
const GROUPS = '/home/admin/staging/albums/inbox';
const MINUTE = 60_000;

Deno.test({ name: 'the organizer takes hand-made stacks along', sanitizeResources: false, sanitizeOps: false }, async (t) => {
  const { vfs } = await testCtx.setup();
  const client: ShellClient = await testCtx.server.createShellClient();
  const cmd = testCommands(client);
  const organize = async (flags = '') => {
    const [result] = (await client.execJson<StagingOrganizeReport>(`staging organize --user admin ${flags}`)).results;
    assertEquals(result.error, undefined);
    return result;
  };
  const nameOf = new Map<string, string>();
  let owner = { uid: 0, gid: 0 };

  /** Indexed photos, each at its instant; answers their paths. */
  const stage = async (photos: Record<string, number>): Promise<string[]> => {
    await vfs.createTree(
      ADMIN_ACCESS,
      FILES,
      Object.entries(photos).map(([name, at]) => {
        const instant = new Date(at).toISOString();
        return {
          type: 'file',
          name,
          props: { ...owner, mode: 0o640 },
          attrs: {
            mimetype: 'image/jpeg',
            size: 1000,
            takenAt: instant.replace('Z', ''),
            takenAtUtc: instant,
            indexedAt: '2026-10-18T00:00:00Z',
            facesAt: '2026-10-18T00:00:00Z',
          },
        };
      }),
    );
    for (const entry of await vfs.children(ADMIN_ACCESS, FILES)) nameOf.set(entry.node.id, entry.name);
    return Object.keys(photos).map((name) => `${FILES}/${name}`);
  };

  /** The group holding the photo `name`: its path, key and member names, and its stacks once refreshed. */
  const holderOf = async (name: string) => {
    for (const entry of await vfs.children<{ autoAlbum?: AutoAlbumMeta }>(ADMIN_ACCESS, GROUPS, { types: ['album'] })) {
      const path = `${GROUPS}/${entry.name}`;
      const members = (await vfs.children(ADMIN_ACCESS, path, { follow: false })).filter((link) => link.name !== COVER_LINK_NAME)
        .map((link) => link.node.props.softlink?.split('/').pop());
      if (!members.includes(name)) continue;
      await cmd.shouldSucceed(`album-stack refresh ${path}`);
      const stacks = parseAlbumMediaStacks((await vfs.get<Record<string, unknown>>(ADMIN_ACCESS, path)).attrs[MEDIA_STACKS_ATTR]);
      return {
        path,
        key: entry.node.attrs.autoAlbum?.key,
        members,
        stacks: (stacks?.groups ?? []).map((group) => [group.frontId, ...group.memberIds].map((id) => nameOf.get(id))),
        apart: (stacks?.excludedIds ?? []).map((id) => nameOf.get(id)),
      };
    }
    throw new Error(`${name} is in no group`);
  };

  /** Stack `names` in the group at `path` by hand, `front` its front. */
  const stack = async (path: string, names: string[], front: string) => {
    await cmd.shouldSucceed(`album-stack refresh ${path}`);
    await cmd.shouldSucceed(`album-stack stack ${path} ${names.map((name) => `${FILES}/${name}`).join(' ')}`);
    await cmd.shouldSucceed(`album-stack front ${path} ${FILES}/${front}`);
  };

  try {
    await cmd.shouldSucceed('staging init --user admin');
    await cmd.shouldSucceed(`mkdir -p ${FILES}`);
    const home = await vfs.get(ADMIN_ACCESS, '/home/admin');
    owner = { uid: home.props.uid, gid: home.props.gid };

    await t.step('a year’s Everyday lane divided into months', async () => {
      // Two photos every other day of 2017, none of them a day of its own.
      await stage(Object.fromEntries(Array.from({ length: 180 }, (_, d) => [0, 1].map((i) => [`q${d}-${i}.jpg`, Date.UTC(2017, 0, 1 + d * 2, 12, i)] as const)).flat()));
      await organize();
      const lane = await holderOf('q0-0.jpg');
      assertEquals([lane.key, lane.members.length], ['loose:2017', 360]);
      await stack(lane.path, ['q1-0.jpg', 'q1-1.jpg', 'q2-0.jpg'], 'q1-1.jpg');
      // Two in January, two in February: no month holds it whole.
      await stack(lane.path, ['q14-0.jpg', 'q14-1.jpg', 'q16-0.jpg', 'q16-1.jpg'], 'q16-1.jpg');
      await cmd.shouldSucceed(`album-stack separate ${lane.path} ${FILES}/q3-0.jpg`);

      await stage(Object.fromEntries(Array.from({ length: 60 }, (_, d) => [`more-${d}.jpg`, Date.UTC(2017, 0, 2 + d * 2, 12)])));
      await organize();
      const january = await holderOf('q0-0.jpg');
      assertEquals(january.key, 'loose:2017-01');
      assertEquals(january.stacks, [
        ['q1-1.jpg', 'q1-0.jpg', 'q1-1.jpg', 'q2-0.jpg'],
        ['q14-0.jpg', 'q14-0.jpg', 'q14-1.jpg'],
      ]);
      assertEquals(january.apart, ['q3-0.jpg']);
      const february = await holderOf('q16-0.jpg');
      assertEquals([february.key, february.stacks, february.apart], ['loose:2017-02', [['q16-1.jpg', 'q16-0.jpg', 'q16-1.jpg']], []]);
    });

    await t.step('an unpinned group divided again, its photos to a group already there and to a new one', async () => {
      const [first, second] = [Date.UTC(2018, 4, 5, 10), Date.UTC(2018, 7, 18, 10)];
      const day = (name: string, start: number) => Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`${name}-${i}.jpg`, start + i * 5 * MINUTE]));
      const [may, august] = [await stage(day('may', first)), await stage(day('aug', second))];
      await stage(Object.fromEntries(Array.from({ length: 10 }, (_, d) => [`slow-${d}.jpg`, Date.UTC(2018, 1, 1 + d * 4, 12)])));
      // A person's group of both days, but for the photos the May group has.
      await makeGroup(vfs, `${GROUPS}/2018-05-05`, '5 May 2018', may.slice(0, 8), owner);
      await makeGroup(vfs, `${GROUPS}/hand`, 'By hand', [...may.slice(8), ...august], owner);
      await cmd.shouldSucceed('staging pin hand');
      await stack(`${GROUPS}/2018-05-05`, ['may-0.jpg', 'may-1.jpg'], 'may-1.jpg');
      await stack(`${GROUPS}/hand`, ['may-8.jpg', 'may-9.jpg', 'may-10.jpg'], 'may-10.jpg');
      await stack(`${GROUPS}/hand`, ['aug-3.jpg', 'aug-4.jpg'], 'aug-4.jpg');
      await cmd.shouldSucceed(`album-stack separate ${GROUPS}/hand ${FILES}/aug-7.jpg`);
      await organize();
      assertEquals((await holderOf('may-8.jpg')).path, `${GROUPS}/hand`);

      await cmd.shouldSucceed('staging pin hand --off');
      await organize();
      const [one, other] = [await holderOf('may-0.jpg'), await holderOf('aug-0.jpg')];
      assertNotEquals(one.path, other.path);
      assertEquals([one.members.length, other.members.length], [12, 12]);
      assertEquals(one.stacks, [
        ['may-1.jpg', 'may-0.jpg', 'may-1.jpg'],
        ['may-10.jpg', 'may-8.jpg', 'may-9.jpg', 'may-10.jpg'],
      ]);
      assertEquals([other.stacks, other.apart], [[['aug-4.jpg', 'aug-3.jpg', 'aug-4.jpg']], ['aug-7.jpg']]);
    });

    await t.step('new photos make a quiet day of a lane a group of its own; what stays in the lane keeps its stacks', async () => {
      const [busy, still] = [Date.UTC(2016, 5, 11, 10), Date.UTC(2016, 8, 3, 10)];
      await stage({
        ...Object.fromEntries(Array.from({ length: 10 }, (_, d) => [`calm-${d}.jpg`, Date.UTC(2016, 1, 1 + d * 4, 12)])),
        'party-0.jpg': busy,
        'party-1.jpg': busy + MINUTE,
        'still-0.jpg': still,
        'still-1.jpg': still + MINUTE,
      });
      await organize();
      const lane = await holderOf('party-0.jpg');
      assertEquals([lane.key, lane.members.length], ['loose:2016', 14]);
      await stack(lane.path, ['party-0.jpg', 'party-1.jpg'], 'party-1.jpg');
      await stack(lane.path, ['still-0.jpg', 'still-1.jpg'], 'still-1.jpg');

      await stage(Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`late-${i}.jpg`, busy + (i + 2) * 5 * MINUTE])));
      assertEquals((await organize()).mode, 'incremental');
      const party = await holderOf('party-0.jpg');
      assert(party.path !== lane.path && party.members.length === 22);
      assertEquals(party.stacks, [['party-1.jpg', 'party-0.jpg', 'party-1.jpg']]);
      const left = await holderOf('still-0.jpg');
      assertEquals([left.path, left.stacks], [lane.path, [['still-1.jpg', 'still-0.jpg', 'still-1.jpg']]]);
    });
  } finally {
    client.close();
    await testCtx.teardown();
  }
});
