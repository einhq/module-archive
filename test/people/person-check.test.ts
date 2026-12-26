/**
 * person-check reads the people of a folder many at a time, and stops when it is told to.
 */

import { PEOPLE_ROOT } from '@archive/paths';
import { UNKNOWN_ROOT } from '@archive/people/person';
import { ADMIN_ACCESS, createTestContext } from '@ein/testing';
import { assert, assertEquals } from '@std/assert';

const testCtx = createTestContext({ modules: ['archive'], rootMount: true });

type Issue = { person: string; kind: string; detail: string };

Deno.test({ name: 'person-check', sanitizeResources: false, sanitizeOps: false }, async (t) => {
  const { vfs } = await testCtx.setup();
  const client = await testCtx.server.createShellClient();

  const READS = ['get', 'exists', 'children', 'childrenMany', 'query', 'aggregate', 'getChildLinksByIds', 'getNodesByIds'] as const;
  /** How many times `run` asks for each kind of read. */
  const readsOf = async (run: () => Promise<unknown>): Promise<Record<string, number>> => {
    const counts: Record<string, number> = {};
    const hooked = vfs as unknown as Record<string, unknown>;
    for (const name of READS) {
      const read = (vfs[name] as (...args: unknown[]) => unknown).bind(vfs);
      hooked[name] = (...args: unknown[]) => {
        counts[name] = (counts[name] ?? 0) + 1;
        return read(...args);
      };
    }
    try {
      await run();
    } finally {
      for (const name of READS) delete hooked[name];
    }
    return counts;
  };

  const check = async (root: string): Promise<Issue[]> => JSON.parse(await client.execString(`person-check --json ${root}; true`));

  /** Unidentified people with a birth date, each with a face on a photo from before it. */
  const seed = async (from: number, to: number) => {
    for (let i = from; i < to; i++) {
      const person = await vfs.create(ADMIN_ACCESS, 'person', UNKNOWN_ROOT, `p${i}`, { attrs: { name: `Unknown P${i}`, unnamed: true, born: '2018' } });
      await vfs.ensure(ADMIN_ACCESS, 'directory', `${UNKNOWN_ROOT}/p${i}`, 'events');
      await vfs.create(ADMIN_ACCESS, 'file', `${UNKNOWN_ROOT}/p${i}/events`, 'birth', { attrs: { eventType: 'birth', date: '1990' } });
      await client.exec(`mkdir -p /img && echo x > /img/${i}.jpg && mkdir /img/${i}.jpg/regions`);
      const image = await vfs.update(ADMIN_ACCESS, `/img/${i}.jpg`, { attrs: { takenAt: '2001' } });
      await vfs.create(ADMIN_ACCESS, 'media-region', `/img/${i}.jpg/regions`, 'face-0', { attrs: { fileId: image.id, personId: person.id } });
    }
  };

  try {
    await client.exec(`mkdir -p ${UNKNOWN_ROOT}`);

    await t.step('more people do not take more looks at the people and their folders', async () => {
      await seed(0, 2);
      // The first run also has the shell find the command.
      await check(UNKNOWN_ROOT);
      const few = await readsOf(() => check(UNKNOWN_ROOT));
      await seed(2, 12);
      const many = await readsOf(() => check(UNKNOWN_ROOT));
      // The files a person's faces are on are read by person.
      assertEquals({ ...many, getNodesByIds: 0 }, { ...few, getNodesByIds: 0 });
    });

    await t.step('everyone gets the issues that are theirs', async () => {
      const issues = await check(UNKNOWN_ROOT);
      assertEquals(issues.length, 24);
      assertEquals(issues.filter((issue) => issue.person === `${UNKNOWN_ROOT}/p7`), [
        { person: `${UNKNOWN_ROOT}/p7`, kind: 'face-before-birth', detail: '/img/7.jpg/regions/face-0 was taken before born 2018' },
        { person: `${UNKNOWN_ROOT}/p7`, kind: 'life-date-drift', detail: 'events/birth birth 1990 but born=2018' },
      ]);
    });

    await t.step('ties to people outside the folder, dates of theirs and loops are found', async () => {
      await client.exec(`mkdir -p ${PEOPLE_ROOT}/branch`);
      const [anna, bo, mia] = [`${PEOPLE_ROOT}/anna`, `${PEOPLE_ROOT}/branch/bo`, `${PEOPLE_ROOT}/branch/mia`];
      for (
        const command of [
          `person-create ${anna} --name Anna --born 1990`,
          `person-create ${bo} --name Bo --born 1980`,
          `person-create ${mia} --name Mia`,
          `person-set-parent ${bo} ${anna}`,
          `person-set-parent ${mia} ${bo}`,
        ]
      ) assert((await client.exec(command)).success, command);
      const branch = async () => (await check(`${PEOPLE_ROOT}/branch`)).filter((issue) => issue.person.startsWith(`${PEOPLE_ROOT}/branch/`));
      assertEquals(await branch(), [{ person: bo, kind: 'dates', detail: 'parent anna born 1990 not before child born 1980' }]);

      // Anna a child of Mia, which nothing but the tree says is a loop.
      const tie = async (dir: string, name: string, softlink: string, peerLink: string) => {
        await vfs.ensure(ADMIN_ACCESS, 'directory', dir.slice(0, dir.lastIndexOf('/')), dir.slice(dir.lastIndexOf('/') + 1));
        await vfs.create(ADMIN_ACCESS, 'softlink', dir, name, { props: { softlink }, attrs: { relation: { peerLink } } });
      };
      await tie(`${anna}/parents`, 'mia', mia, `${mia}/children/anna`);
      await tie(`${mia}/children`, 'anna', anna, `${anna}/parents/mia`);
      assertEquals((await branch()).filter((issue) => issue.kind !== 'dates'), [
        { person: bo, kind: 'cycle', detail: 'parent anna is also a descendant' },
        { person: mia, kind: 'cycle', detail: 'parent bo is also a descendant' },
      ]);

      await vfs.unlink(ADMIN_ACCESS, `${anna}/parents/mia`, `${anna}/parents`, { readlink: true });
      await vfs.update(ADMIN_ACCESS, `${anna}/children/bo`, { follow: false, attrs: { relation: { peerLink: '/elsewhere' } } });
      assertEquals((await branch()).filter((issue) => issue.kind !== 'dates'), [
        { person: bo, kind: 'reciprocity', detail: 'parents/anna peer does not point back' },
        { person: mia, kind: 'reciprocity', detail: 'children/anna peer link missing' },
      ]);
    });

    await t.step('killed, it stops reading and reports nothing', async () => {
      let stopped = '';
      const reads = await readsOf(async () => {
        stopped = await client.execString(`person-check --json ${UNKNOWN_ROOT} > /tmp/checked & kill $!; wait $!; echo "code $?"; cat /tmp/checked`);
      });
      assert(/^code (130|143)\n?$/.test(stopped), stopped);
      assertEquals([reads.aggregate, reads.query], [undefined, undefined]);
    });
  } finally {
    await client.close();
    await testCtx.teardown();
  }
});
