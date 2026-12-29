/**
 * What the tests of an undo by the audit trail share: a member's inbox of invented photos in two groups, in a library whose
 * new albums are another account's, and the ways files are filed into an album made for them.
 */
import { ALBUMS_ROOT } from '@archive/paths';
import type { AlbumAddResult } from '@archive/media/api';
import type { StagingPromoteResult, StagingUndoResult } from '@archive/staging/api';
import { ADMIN_ACCESS, createTestContext, type NodeVFS, pgTestContext, type ShellClient, SystemTestHarness, testCommands } from '@ein/testing';
import { assertEquals } from '@std/assert';
import { stoppedAfter } from './audited-store.ts';
import { listing, makeGroup, stagePhotos } from './decisions-fixture.ts';

const testCtx = createTestContext({ modules: ['archive'] });

export const STAGING = '/home/anna/staging';
export const BATCH = `${STAGING}/files/inbox/upload-2019-06-14`;
export const GROUPS = `${STAGING}/albums/inbox`;

type Rows = Awaited<ReturnType<typeof listing>>;
/** Rows without the ids of what is made again: links and groups. */
const madeAgain = (rows: Rows) => rows.map(({ id, ...row }) => row.type === 'file' || row.type === 'directory' ? { id, ...row } : row);

const entriesOf = async (vfs: NodeVFS) => new Set((await listing(vfs, `${STAGING}/journal`)).map((row) => row.name));
export const isUndone = async (vfs: NodeVFS, entry: string) =>
  (await vfs.get<{ stagingJournal: { undoneAt?: string } }>(ADMIN_ACCESS, `${STAGING}/journal/${entry}`)).attrs.stagingJournal.undoneAt !== undefined;

/** The library, who is in it, and what a test does there. */
export type Library = Awaited<ReturnType<typeof openLibrary>>;

const openLibrary = async (clients: ShellClient[], server: Pick<SystemTestHarness, 'createShellClient'>, vfs: NodeVFS) => {
  const admin: ShellClient = await server.createShellClient();
  clients.push(admin);
  const cmd = testCommands(admin);
  await cmd.shouldSucceed('group-exists users || group-create users --gid 1002');
  // New albums are the archive's, shared with everyone who uses it, as a library is set up.
  await cmd.shouldSucceed('user-create archive --uid 3300 && user-create anna --uid 3400 && user-passwd anna --new-password secret1 && staging init --user anna');
  await cmd.shouldSucceed('config set CFG_DEFAULT_ACCESS_OWNER archive && config set CFG_DEFAULT_ACCESS_GROUP users && config set CFG_DEFAULT_ACCESS_MODE 0755');
  await cmd.shouldSucceed(`mkdir -p ${ALBUMS_ROOT} && chmod 777 ${ALBUMS_ROOT}`);
  const signIn = async (username: string, password: string): Promise<ShellClient> => {
    const client = await server.createShellClient({ username, password });
    clients.push(client);
    return client;
  };
  const anna = await signIn('anna', 'secret1');
  const asAnna = testCommands(anna);
  await asAnna.shouldSucceed(`hidden on --password=secret1 && mkdir -p ${BATCH}`);
  await cmd.shouldSucceed('hidden on --password=admin');
  const { uid, gid } = (await vfs.get(ADMIN_ACCESS, '/home/anna')).props;
  const owner = { uid, gid };

  const lake = await stagePhotos(vfs, BATCH, 'lake', 3, owner);
  const pier = await stagePhotos(vfs, BATCH, 'pier', 2, owner);
  const folder = `${BATCH}/reef`;
  await asAnna.shouldSucceed(`mkdir ${folder} && chmod 0700 ${folder}`);
  const [coral] = await stagePhotos(vfs, folder, 'coral', 1, owner);
  await vfs.createTree(ADMIN_ACCESS, lake[0], [{ type: 'directory', name: 'thumbnails', props: { ...owner, mode: 0o750 } }]);
  await asAnna.shouldSucceed(`chmod 0600 ${coral} && access-set ${lake[1]} -m g:users:r`);
  const lakes = `${GROUPS}/2019-06-14`;
  const piers = `${GROUPS}/2019-06-15`;
  await makeGroup(vfs, lakes, 'Lake weekend', lake, owner);
  await makeGroup(vfs, piers, 'Pier', [...pier, lake[2]], owner);
  await vfs.update(ADMIN_ACCESS, lakes, { attrs: { stagingMatches: { memberKey: 'x', matches: [] } } });

  const state = async () => {
    const groups = await listing(vfs, GROUPS);
    return {
      inbox: madeAgain(await listing(vfs, BATCH)),
      under: [await listing(vfs, lake[0]), await listing(vfs, folder)],
      groups: madeAgain(groups),
      members: Object.fromEntries(await Promise.all(groups.map(async (group) => [group.name, madeAgain(await listing(vfs, `${GROUPS}/${group.name}`))]))),
      library: (await listing(vfs, ALBUMS_ROOT)).map((row) => row.name),
    };
  };
  const undo = (entry: string, by = anna) => by.execJson<StagingUndoResult>(`staging undo ${entry}${by === admin ? ' --user anna' : ''}`);
  /** The entry `work` makes. */
  const entryOf = async (work: () => Promise<unknown>): Promise<string | undefined> => {
    const had = await entriesOf(vfs);
    await work();
    return [...(await entriesOf(vfs)).difference(had)][0];
  };

  const ways: [string, () => Promise<unknown>][] = [
    ['a group that became the album', () => anna.execJson<StagingPromoteResult>(`staging promote ${lakes}`)],
    ['an album made of some of a group', () => anna.execJson<StagingPromoteResult>(`staging promote ${lakes} --except ${lake[1]}`)],
    ['two groups filed into one', () => anna.execJson<StagingPromoteResult>(`staging promote ${lakes} ${piers} --name 'Both'`)],
    ['a private album', () => anna.execJson<StagingPromoteResult>(`staging promote ${lakes} --access private`)],
    ['album add --create, with a folder', () => anna.execJson<AlbumAddResult>(`album add --create ${ALBUMS_ROOT}/Reef ${lake[0]} ${pier[0]} ${folder}`)],
    ['an album shared by itself afterwards', async () => {
      const { album } = await anna.execJson<StagingPromoteResult>(`staging promote ${lakes} --access unshared`);
      await anna.exec(`access-set ${album!.path} --mode=0755 --default-owner -m g:users:rx`);
    }],
    ['an album hidden afterwards', async () => {
      const { album } = await anna.execJson<StagingPromoteResult>(`staging promote ${lakes} --access private`);
      await anna.exec(`access-set ${album!.path} --hide`);
    }],
  ];
  return { vfs, admin, anna, signIn, cmd, asAnna, owner, lake, pier, folder, coral, lakes, piers, state, undo, entryOf, ways };
};

/** Run `test` on a library of its own, in memory. */
export const withLibrary = async (test: (library: Library) => Promise<void>): Promise<void> => {
  const clients: ShellClient[] = [];
  const { vfs } = await testCtx.setup();
  try {
    await test(await openLibrary(clients, testCtx.server, vfs));
  } finally {
    for (const client of clients) client.close();
    await testCtx.teardown();
  }
};

/** `withLibrary`, on PostgreSQL. */
export const withPgLibrary = async (test: (library: Library) => Promise<void>): Promise<void> => {
  const clients: ShellClient[] = [];
  const ctx = pgTestContext();
  const harness = new SystemTestHarness({ ssh: false, modules: ['archive'], pg: { pool: ctx.pool, prefix: ctx.prefix } });
  try {
    const { vfs } = await harness.start();
    await test(await openLibrary(clients, harness, vfs));
  } finally {
    for (const client of clients) client.close();
    await harness.stop();
    await ctx.teardown();
  }
};

/** Undo every way of filing into an album made for it, by the member (`her`) or an administrator, whole and stopped after each of its writes and run again. */
export const undoEachWay = (t: Deno.TestContext, who: 'her' | 'an administrator'): Promise<void> =>
  withLibrary(async ({ vfs, admin, anna, state, undo, entryOf, ways }) => {
    const by = who === 'her' ? anna : admin;
    for (const [way, file] of ways) {
      await t.step(`${way}: undone, and stopped after each write and run again`, async () => {
        const before = await state();
        const whole = (await entryOf(file))!;
        let answer: StagingUndoResult | undefined;
        const writes = await stoppedAfter(vfs, Infinity, async () => answer = await undo(whole, by));
        assertEquals(answer!.failed, []);
        assertEquals(await state(), before);
        for (let after = 1; after <= writes; after++) {
          const entry = (await entryOf(file))!;
          await stoppedAfter(vfs, after, () => undo(entry, by));
          if (!(await isUndone(vfs, entry))) assertEquals((await undo(entry, by)).failed, [], `stopped after ${after} of ${writes}`);
          assertEquals(await state(), before, `stopped after ${after} of ${writes}`);
        }
      });
    }
  });
