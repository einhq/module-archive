/**
 * cluster-voices: the undecided voices of recordings join the person like voices belong to, and the
 * ones left over become one unnamed person, with hidden recordings left out of both.
 */

import { MODE_HIDDEN } from '@ein/client';
import { PEOPLE_ROOT } from '@archive/paths';
import { assertEquals } from '@std/assert';
import { ADMIN_ACCESS, createTestContext } from '@ein/testing';

const testCtx = createTestContext({ modules: ['archive'] });

type Summary = { voices: number; tagged: number; written: number; created: number; clusterTagged: number };

const DIM = 8;
const HALF = DIM / 2;

/** Two orthogonal directions, one per half of the coordinates — cosine 0 apart. */
const near = (group: number, seed: number) => Array.from({ length: DIM }, (_, i) => (Math.floor(i / HALF) === group ? (i % HALF === seed % HALF ? 1.02 : 1) : 0));

Deno.test({
  name: 'cluster-voices',
  sanitizeResources: false,
  sanitizeOps: false,
}, async (t) => {
  const { vfs } = await testCtx.setup();
  const client = await testCtx.server.createShellClient();

  /** A recording with one voice; returns the recording's path. */
  const addRecording = async (name: string, vector: number[], attrs: Record<string, unknown> = {}) => {
    const file = `/rec/${name}.mp4`;
    await client.exec(`echo x > ${file} && mkdir -p ${file}/metadata/transcript/speakers`);
    const fileId = (await vfs.get(ADMIN_ACCESS, file)).id;
    const speakers = `${file}/metadata/transcript/speakers`;
    await vfs.create(ADMIN_ACCESS, 'embedding', speakers, 's0', { attrs: { embeddingType: 'voice', capacity: DIM, fileId, talkSeconds: 30, ...attrs } });
    const handle = await vfs.open(ADMIN_ACCESS, `${speakers}/s0`, { mode: 'w' });
    try {
      await handle.write(new TextEncoder().encode(JSON.stringify(vector)));
    } finally {
      await handle.close();
    }
    return file;
  };
  const personOf = async (file: string) => (await vfs.get<{ personId?: string }>(ADMIN_ACCESS, `${file}/metadata/transcript/speakers/s0`)).attrs.personId ?? null;
  const setHidden = async (path: string, hidden: boolean) => {
    const mode = (await vfs.get(ADMIN_ACCESS, path)).props.mode;
    await vfs.update(ADMIN_ACCESS, path, { props: { mode: hidden ? mode | MODE_HIDDEN : mode & ~MODE_HIDDEN } });
  };
  /** Run as an administrator who sees hidden things. */
  const cluster = async (flags: string): Promise<Summary> => {
    await client.execString('hidden on --password=admin');
    try {
      return await client.execJson<Summary>(`cluster-voices ${flags}`);
    } finally {
      await client.execString('hidden off');
    }
  };

  try {
    await client.exec(`mkdir -p /rec ${PEOPLE_ROOT} && mknode -t person ${PEOPLE_ROOT}/anna`);
    const annaId = (await vfs.get(ADMIN_ACCESS, `${PEOPLE_ROOT}/anna`)).id;
    const named = await addRecording('named', near(0, 0), { personId: annaId, personSource: 'manual' });
    const like = await addRecording('like', near(0, 1));
    const strangers: string[] = [];
    for (let i = 0; i < 3; i++) strangers.push(await addRecording(`stranger-${i}`, near(1, i)));

    await t.step('a voice of a hidden recording decides nobody, joins nobody and is in no cluster', async () => {
      await setHidden(named, true);
      await setHidden(strangers[0], true);
      const res = await cluster('--create-people');
      assertEquals([res.voices, res.tagged, res.written, res.created], [3, 0, 0, 0]);
      assertEquals([await personOf(like), await personOf(strangers[1])], [null, null]);
      await setHidden(named, false);

      await setHidden(like, true);
      assertEquals((await cluster('')).written, 0);
      assertEquals(await personOf(like), null);
      await setHidden(like, false);
      await setHidden(strangers[0], false);
    });

    await t.step('shown, a voice joins the person it is like, and the rest become one unnamed person', async () => {
      const res = await cluster('--create-people');
      assertEquals([res.voices, res.tagged, res.written, res.created, res.clusterTagged], [5, 1, 1, 1, 3]);
      assertEquals(await personOf(like), annaId);
      const people = await Promise.all(strangers.map(personOf));
      assertEquals([new Set(people).size, people[0] !== null && people[0] !== annaId], [1, true]);
    });
  } finally {
    await client.close();
    await testCtx.teardown();
  }
});
