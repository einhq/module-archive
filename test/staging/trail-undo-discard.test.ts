/**
 * The undo of a discard by the audit trail: the files are back where they were and in their groups, by the member and by an
 * administrator, stopped after every write and run again, of a discard cut off too. Neither the journal entry nor
 * what the trash says of a file is believed, and an administrator's undo restores nobody else's trash.
 */
import { ALBUMS_ROOT } from '@archive/paths';
import type { StagingDiscardResult, StagingUndoResult } from '@archive/staging/api';
import type { AutoAlbumMeta } from '@archive/staging/auto-album';
import { assertEquals, assertStringIncludes } from '@std/assert';
import { ADMIN_ACCESS, createTestContext, type ShellClient, testCommands } from '@ein/testing';
import { stoppedAfter } from './audited-store.ts';
import { listing, makeGroup, readMembers, stagePhotos } from './decisions-fixture.ts';
import { decideAsOlderRelease } from './older-release.ts';
import { BATCH, GROUPS, isUndone, type Library, STAGING, withLibrary } from './trail-fixture.ts';

/** The ways of discarding that the library's own groups and files go through. */
const waysOf = ({ anna, admin, lake, lakes, piers, folder }: Library): [string, () => Promise<unknown>, by: 'her' | 'an administrator'][] => [
  ['a group', () => anna.execJson(`staging discard ${lakes}`), 'her'],
  ['a group but one photo, which it is pinned for', () => anna.execJson(`staging discard ${lakes} --except ${lake[1]}`), 'her'],
  ['two groups and a folder', () => anna.execJson(`staging discard ${lakes} ${piers} ${folder}`), 'her'],
  ["a group, into an administrator's trash", () => admin.execJson(`staging discard ${lakes}`), 'an administrator'],
];

const trashOf = async ({ vfs }: Pick<Library, 'vfs'>, home: string) => (await listing(vfs, `${home}/.trash`)).length;
/** What is left in either trash. */
const trashes = async (library: Library) => await trashOf(library, '/home/anna') + await trashOf(library, '/home/admin');

for (const who of ['her', 'an administrator'] as const) {
  Deno.test(
    { name: `a discard undone by ${who}, stopped after each write and run again`, sanitizeResources: false, sanitizeOps: false },
    (t) =>
      withLibrary(async (library) => {
        const { vfs, admin, anna, state, undo, entryOf } = library;
        const by = who === 'her' ? anna : admin;
        for (const [way, discard, maker] of waysOf(library)) {
          if (who === 'her' && maker !== 'her') continue;
          await t.step(way, async () => {
            const before = await state();
            const whole = (await entryOf(discard))!;
            let answer: StagingUndoResult | undefined;
            const writes = await stoppedAfter(vfs, Infinity, async () => answer = await undo(whole, by));
            assertEquals([answer!.failed, answer!.undone], [[], [whole]]);
            assertEquals(await state(), before);
            for (let after = 1; after <= writes; after++) {
              const entry = (await entryOf(discard))!;
              await stoppedAfter(vfs, after, () => undo(entry, by));
              if (!(await isUndone(vfs, entry))) assertEquals((await undo(entry, by)).failed, [], `stopped after ${after} of ${writes}`);
              assertEquals([await state(), await trashes(library)], [before, 0], `stopped after ${after} of ${writes}`);
            }
          });
        }
      }),
  );
}

Deno.test({ name: 'a discard cut off after each of its writes, and undone', sanitizeResources: false, sanitizeOps: false }, (t) =>
  withLibrary(async (library) => {
    const { vfs, admin, anna, state, undo, entryOf } = library;
    for (const [way, discard, maker] of waysOf(library)) {
      await t.step(way, async () => {
        const before = await state();
        for (let after = 2;; after++) {
          let made = 0;
          const entry = await entryOf(async () => made = await stoppedAfter(vfs, after, discard));
          if (entry !== undefined) assertEquals((await undo(entry, maker === 'her' ? anna : admin)).failed, [], `stopped after ${after}`);
          assertEquals([await state(), await trashes(library)], [before, 0], `stopped after ${after}`);
          if (made < after) break;
        }
      });
    }
  }));

Deno.test({ name: 'what the undo of a discard believes, and what it says', sanitizeResources: false, sanitizeOps: false }, (t) =>
  withLibrary(async (library) => {
    const { vfs, admin, anna, cmd, asAnna, owner, lake, pier, lakes, state, undo } = library;
    const discard = (paths: string[], by: ShellClient = anna) => by.execJson<StagingDiscardResult>(`staging discard ${paths.join(' ')}`);
    const write = (entry: string, plan: unknown) => asAnna.shouldSucceed(`echo '${JSON.stringify(plan)}' > ${STAGING}/journal/${entry}`);
    await cmd.shouldSucceed('user-create berta --uid 3500 && user-passwd berta --new-password secret2');
    const berta = await library.signIn('berta', 'secret2');
    const bertas = `${ALBUMS_ROOT}/Bertas`;
    await cmd.shouldSucceed(`mkdir ${bertas} && chown berta ${bertas} && chmod 0755 ${bertas}`);
    const [hers] = await stagePhotos(vfs, bertas, 'hers', 1, { uid: 3500, gid: owner.gid });
    const hersId = (await vfs.get(ADMIN_ACCESS, hers)).id;
    const { batch } = await berta.execJson<{ batch: string }>(`trash put --batch ${hers}`);
    const bertasTrash = () => trashOf(library, '/home/berta');

    await t.step('an entry that names another trash restores nothing of it, whoever undoes it', async () => {
      for (const maker of [anna, admin]) {
        for (const by of [anna, admin]) {
          const before = await state();
          const { journal } = await discard([lakes], maker);
          await write(journal!, { kind: 'trashed', home: '/home/berta', batches: [batch], groups: [] });
          if (maker === admin && by === anna) {
            assertStringIncludes((await anna.exec(`staging undo ${journal}`)).error ?? '', 'which you cannot reach');
            assertEquals(await isUndone(vfs, journal!), false);
            await undo(journal!, admin);
          } else assertEquals((await undo(journal!, by)).failed, []);
          assertEquals(await state(), before);
          assertEquals([await vfs.exists(ADMIN_ACCESS, hers), await bertasTrash()], [false, 1]);
        }
      }
    });

    await t.step('an entry she wrote herself restores no trash but her own', async () => {
      const forged = '01HZXY7Z9ABCDEFG8JKMNPQRW5';
      const attrs = { inbox: 'anna', category: 'inbox', action: 'discard', files: 1, summary: 'forged', at: new Date().toISOString(), state: 'done', batches: [batch] };
      await write(forged, { kind: 'trashed', home: '/home/berta', batches: [batch], groups: [] });
      await asAnna.shouldSucceed(`attrs -J 'stagingJournal=${JSON.stringify(attrs)}' ${STAGING}/journal/${forged}`);
      assertStringIncludes((await admin.exec(`staging undo ${forged} --user anna`)).error ?? '', 'which the server has no record of');
      assertEquals([await vfs.exists(ADMIN_ACCESS, hers), await bertasTrash(), await isUndone(vfs, forged)], [false, 1, false]);
      await cmd.shouldSucceed(`rm ${STAGING}/journal/${forged}`);
    });

    await t.step('nor does a decision someone else forged in her journal put a file where neither may write', async () => {
      const vault = `${ALBUMS_ROOT}/Vault`;
      const open = `${ALBUMS_ROOT}/Open`;
      await cmd.shouldSucceed(`mkdir -p ${vault} ${open} && chmod 0700 ${vault} && chmod 0777 ${open}`);
      const { id: vaultId } = await vfs.get(ADMIN_ACCESS, vault);
      const [evil] = await stagePhotos(vfs, BATCH, 'evil', 1, { uid: 3500, gid: owner.gid });
      await asAnna.shouldSucceed(`chmod 0777 /home/anna ${STAGING} ${STAGING}/journal ${STAGING}/files ${STAGING}/files/inbox ${BATCH}`);
      const bertasOwn = '/home/berta/staging/files/inbox/own';
      const asBerta = testCommands(berta);
      await asBerta.shouldSucceed(`staging init && mkdir -p ${bertasOwn}`);
      const [bait] = await stagePhotos(vfs, bertasOwn, 'bait', 1, { uid: 3500, gid: owner.gid });
      const [one, two, forged] = ['01HZXY7Z9ABCDEFG8JKMNPQRW6', '01HZXY7Z9ABCDEFG8JKMNPQRW7', '01HZXY7Z9ABCDEFG8JKMNPQRW8'];
      const trash = `${open}/admin/.trash`;
      const attrs = JSON.stringify({ inbox: 'anna', category: 'inbox', action: 'discard', files: 1, summary: 'forged', at: new Date().toISOString(), state: 'done' });
      const steps = [
        `mkdir -p ${trash}/${one}`,
        `mknode -t directory --as origParentId=${vaultId} --as origPath=${evil} ${trash}/${one}/${two}`,
        `mv ${evil} ${trash}/${one}/${two}/evil-0.jpg`,
        `mknode -t file ${STAGING}/journal/${forged}`,
        `attrs -J 'stagingJournal=${attrs}' ${STAGING}/journal/${forged}`,
      ];
      await berta.exec(`trash() { ${steps.join('; ')}; }; staging discard ${bait}`);
      assertEquals([await vfs.exists(ADMIN_ACCESS, `${trash}/${one}/${two}/evil-0.jpg`), await vfs.exists(ADMIN_ACCESS, `${STAGING}/journal/${forged}`)], [true, true]);
      assertStringIncludes((await admin.exec(`staging undo ${forged} --user anna`)).error ?? '', 'made by neither anna nor an administrator');
      assertEquals([await listing(vfs, vault), await isUndone(vfs, forged)], [[], false]);
      await cmd.shouldSucceed(
        `rm -r ${open} ${vault} ${STAGING}/journal/${forged} && chmod 0700 /home/anna ${STAGING} ${STAGING}/journal ${STAGING}/files ${STAGING}/files/inbox`,
      );
    });

    await t.step('how it is undone goes by what it was made as, not by what the entry says now', async () => {
      const before = await state();
      const { journal } = await discard([lakes], admin);
      const path = `${STAGING}/journal/${journal}`;
      const { attrs } = await vfs.get<{ stagingJournal: Record<string, unknown> }>(ADMIN_ACCESS, path);
      await asAnna.shouldSucceed(`attrs -J 'stagingJournal=${JSON.stringify({ ...attrs.stagingJournal, action: 'edit' })}' ${path}`);
      const { restoredFiles, failed } = await undo(journal!, admin);
      assertEquals([restoredFiles, failed, await state()], [3, [], before]);
    });

    await t.step('a group follows its files to the folder they were in, renamed since', async () => {
      const [from, to] = [`${BATCH}/fen`, `${BATCH}/marsh`];
      await asAnna.shouldSucceed(`mkdir ${from}`);
      const fens = await stagePhotos(vfs, from, 'fen', 2, owner);
      await makeGroup(vfs, `${GROUPS}/2019-11-01`, 'Fen', fens, owner);
      const { journal } = await discard([`${GROUPS}/2019-11-01`]);
      await asAnna.shouldSucceed(`mv ${from} ${to}`);
      const { restoredGroups, failed } = await undo(journal!);
      assertEquals([restoredGroups, failed], [[`${GROUPS}/2019-11-01`], []]);
      assertEquals((await readMembers(vfs, `${GROUPS}/2019-11-01`)).toSorted(), fens.map((path) => path.replace(from, to)));
      await cmd.shouldSucceed(`rm -r ${to} ${GROUPS}/2019-11-01`);
    });

    await t.step('a group is told of when the folder of its files has left the category', async () => {
      await asAnna.shouldSucceed(`mkdir ${BATCH}/heath`);
      const heath = await stagePhotos(vfs, `${BATCH}/heath`, 'heath', 1, owner);
      await makeGroup(vfs, `${GROUPS}/2019-11-02`, 'Heath', heath, owner);
      const { journal } = await discard([`${GROUPS}/2019-11-02`]);
      await asAnna.shouldSucceed(`mv ${BATCH}/heath /home/anna/heath`);
      const { restoredFiles, failed } = await undo(journal!);
      assertEquals([restoredFiles, failed.map((each) => each.files), await vfs.exists(ADMIN_ACCESS, '/home/anna/heath/heath-0.jpg')], [1, [[`${GROUPS}/2019-11-02`]], true]);
    });

    await t.step('a photo put where its entry of the trash was is kept', async () => {
      const [photo] = await stagePhotos(vfs, BATCH, 'kept', 1, owner);
      const { journal, batches } = await discard([photo]);
      const batchDir = `/home/anna/.trash/${batches[0]}`;
      const [{ name }] = await listing(vfs, batchDir);
      await asAnna.shouldSucceed(`mv ${batchDir}/${name}/kept-0.jpg ${batchDir}/aside && rmdir ${batchDir}/${name} && mv ${batchDir}/aside ${batchDir}/${name}`);
      await undo(journal!);
      assertEquals((await vfs.get(ADMIN_ACCESS, `${batchDir}/${name}`)).type, 'file');
      await cmd.shouldSucceed(`rm -r ${batchDir}`);
    });

    await t.step('files go back to where they were, whatever the trash says of them', async () => {
      const before = await state();
      const { journal, batches } = await discard([lakes]);
      const [batchDir] = batches.map((id) => `/home/anna/.trash/${id}`);
      const target = (await vfs.get(ADMIN_ACCESS, ALBUMS_ROOT)).id;
      for (const { name } of await listing(vfs, batchDir)) {
        await asAnna.shouldSucceed(`attrs ${batchDir}/${name} -s origPath=${ALBUMS_ROOT}/taken.jpg -s origParentId=${target}`);
      }
      assertEquals((await undo(journal!, admin)).failed, []);
      assertEquals(await state(), before);
    });

    await t.step('what an administrator discarded does not go through a link she put in the place of its folder', async () => {
      const cove = `${BATCH}/cove`;
      await asAnna.shouldSucceed(`mkdir ${cove}`);
      const [photo] = await stagePhotos(vfs, cove, 'cove', 1, owner);
      const { journal } = await discard([photo], admin);
      await asAnna.shouldSucceed(`rmdir ${cove} && ln -s ${bertas} ${cove}`);
      assertStringIncludes((await admin.exec(`staging undo ${journal} --user anna`)).error ?? '', 'is not there any more: make that folder again first');
      assertEquals([await listing(vfs, bertas), await isUndone(vfs, journal!)], [[], false]);
      await asAnna.shouldSucceed(`rm ${cove} && mkdir ${cove}`);
      assertEquals([(await undo(journal!, admin)).failed, await vfs.exists(ADMIN_ACCESS, photo)], [[], true]);
      await asAnna.shouldSucceed(`rm -r ${cove}`);
    });

    await t.step('what else is in the batch stays there', async () => {
      const [mine] = await stagePhotos(vfs, '/home/anna', 'mine', 1, owner);
      const { journal, batches } = await discard([pier[0]]);
      await asAnna.shouldSucceed(`trash put --batch=${batches[0]} ${mine}`);
      assertEquals((await undo(journal!)).failed, []);
      assertEquals([await vfs.exists(ADMIN_ACCESS, pier[0]), await vfs.exists(ADMIN_ACCESS, mine)], [true, false]);
      await asAnna.shouldSucceed(`trash restore ${batches[0]} && rm ${mine}`);
    });

    await t.step('what was emptied is reported with its batch, and the rest is back', async () => {
      const gone = await stagePhotos(vfs, BATCH, 'gone', 3, owner);
      const first = await discard(gone.slice(0, 2));
      const [{ name }] = await listing(vfs, `/home/anna/.trash/${first.batches[0]}`);
      await asAnna.shouldSucceed(`trash empty ${first.batches[0]}/${name}`);
      const some = await undo(first.journal!);
      assertEquals([some.restoredFiles, some.failed.map((each) => each.files)], [1, [[`trash batch ${first.batches[0]}: 1 of 2 are not in the trash any more`]]]);
      const second = await discard([gone[2]]);
      await asAnna.shouldSucceed(`trash empty ${second.batches[0]}`);
      const none = await undo(second.journal!);
      assertEquals([none.restoredFiles, none.failed.map((each) => each.files)], [0, [[`trash batch ${second.batches[0]}: not in the trash`]]]);
      await cmd.shouldSucceed(`rm -f ${gone.join(' ')}`);
    });

    await t.step('files restored on the Trash page are in their groups again, and one moved since is told of', async () => {
      const before = await state();
      const { journal, batches } = await discard([lakes]);
      await asAnna.shouldSucceed(`trash restore ${batches[0]}`);
      assertEquals((await undo(journal!)).failed, []);
      assertEquals(await state(), before);
      const [far] = await stagePhotos(vfs, BATCH, 'far', 1, owner);
      const again = await discard([far]);
      await asAnna.shouldSucceed(`trash restore ${again.batches[0]} && mv ${far} /home/anna/far.jpg`);
      assertEquals((await undo(again.journal!)).failed.map((each) => each.files), [['/home/anna/far.jpg']]);
    });

    await t.step('a hidden photo is asked for, and then comes back', async () => {
      const [veiled] = await stagePhotos(vfs, BATCH, 'veiled', 1, owner);
      await asAnna.shouldSucceed(`access-set ${veiled} --hide`);
      const { journal } = await discard([veiled]);
      await asAnna.shouldSucceed('hidden off');
      assertStringIncludes((await anna.exec(`staging undo ${journal}`)).error ?? '', 'while they show hidden things');
      await asAnna.shouldSucceed('hidden on --password=secret1');
      assertEquals([(await undo(journal!)).failed, await vfs.exists(ADMIN_ACCESS, veiled)], [[], true]);
      await cmd.shouldSucceed(`rm ${veiled}`);
    });

    await t.step('a photo the organizer grouped while it was restored is in its own group alone', async () => {
      const organizers = `${GROUPS}/2019-10-01`;
      const reeds = await stagePhotos(vfs, BATCH, 'reed', 2, owner);
      await makeGroup(vfs, `${GROUPS}/2019-10-02`, 'Reeds', reeds, owner);
      const { journal } = await discard([reeds[0]]);
      // Cut off once the file is back, before its group has it.
      for (let after = 1; !(await vfs.exists(ADMIN_ACCESS, reeds[0])); after++) await stoppedAfter(vfs, after, () => undo(journal!));
      await makeGroup(vfs, organizers, 'Found', [reeds[0]], owner);
      assertEquals((await undo(journal!)).failed, []);
      assertEquals([await vfs.exists(ADMIN_ACCESS, organizers), (await readMembers(vfs, `${GROUPS}/2019-10-02`)).toSorted()], [false, reeds]);
      const { attrs } = await vfs.get<{ autoAlbum: AutoAlbumMeta }>(ADMIN_ACCESS, `${GROUPS}/2019-10-02`);
      assertEquals([attrs.autoAlbum.memberCount, attrs.autoAlbum.pinned], [2, undefined]);
    });

    await t.step('a function of hers named trash waits for no lock the undo holds', async () => {
      const { journal } = await discard([lake[0]]);
      await asAnna.shouldSucceed(`trash() { staging organize >/dev/null; command trash "$@"; }; staging undo ${journal}`);
      assertEquals(await vfs.exists(ADMIN_ACCESS, lake[0]), true);
      await asAnna.shouldSucceed('unset -f trash');
    });

    assertEquals((await vfs.getNodesByIds(ADMIN_ACCESS, [hersId])).size, 1);
  }));

const oldCtx = createTestContext({ modules: ['archive'] });
Deno.test({ name: 'a discard by archive up to 0.22.23, undone by its plan', sanitizeResources: false, sanitizeOps: false }, async () => {
  const { vfs } = await oldCtx.setup();
  const client = await oldCtx.server.createShellClient();
  try {
    decideAsOlderRelease(vfs);
    await client.exec(`staging init && mkdir -p /home/admin/staging/files/inbox/old`);
    const { uid, gid } = (await vfs.get(ADMIN_ACCESS, '/home/admin')).props;
    const [photo] = await stagePhotos(vfs, '/home/admin/staging/files/inbox/old', 'old', 1, { uid, gid });
    const { journal } = await client.execJson<StagingDiscardResult>(`staging discard ${photo}`);
    const { restoredFiles, failed } = await client.execJson<StagingUndoResult>(`staging undo ${journal}`);
    assertEquals([restoredFiles, failed, await vfs.exists(ADMIN_ACCESS, photo)], [1, [], true]);
  } finally {
    client.close();
    await oldCtx.teardown();
  }
});
