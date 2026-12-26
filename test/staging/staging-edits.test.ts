/**
 * The grouping verbs as the inbox's owner makes them, not an administrator: Anna Andersson splits,
 * regroups, merges, deletes, renames and pins her own organizer-made groups, which stay hers and
 * private. A split and a dismissal last through two organizer runs; undoing the split gives the
 * group back, and the next run does not split it again. A lane is not split, merged or deleted; a
 * group that changed since it was read is refused; an edit made while the organizer runs waits
 * for it; two halves merged back side by side stay one without a pin; a new group or a merge with
 * photos of a named folder, or a screenshot, is pinned and stays. An administrator names her
 * groups by slug with --user. The photos are invented.
 */
import type { StagingEditResult, StagingJournalPage, StagingOrganizeReport, StagingUndoResult } from '@archive/staging/api';
import { MEDIA_STACKS_ATTR, parseAlbumMediaStacks } from '@archive/media/media-stacks';
import { type AutoAlbumMeta, COVER_LINK_NAME } from '@archive/staging/auto-album';
import { assert, assertEquals } from '@std/assert';
import { ADMIN_ACCESS, createTestContext, type NodeVFS, type ShellClient, testCommands } from '@ein/testing';

const testCtx = createTestContext({ modules: ['archive'] });

const STAGING = '/home/anna/staging';
const BATCH = `${STAGING}/files/inbox/upload-2019-06-14`;
const GROUPS = `${STAGING}/albums/inbox`;

type Group = { slug: string; path: string; name?: string; meta: AutoAlbumMeta; members: string[] };

/** Every group of Anna's inbox, with its member link targets, by slug. */
const groups = async (vfs: NodeVFS): Promise<Group[]> => {
  const entries = await vfs.children<{ name?: string; autoAlbum?: AutoAlbumMeta }>(ADMIN_ACCESS, GROUPS);
  const out: Group[] = [];
  for (const entry of entries.filter((each) => each.node.type === 'album')) {
    const links = await vfs.children(ADMIN_ACCESS, `${GROUPS}/${entry.name}`);
    out.push({
      slug: entry.name,
      path: `${GROUPS}/${entry.name}`,
      name: entry.node.attrs.name,
      meta: entry.node.attrs.autoAlbum!,
      members: links.filter((link) => link.name !== COVER_LINK_NAME).map((link) => link.node.props.softlink!).sort(),
    });
  }
  return out.sort((a, b) => a.slug.localeCompare(b.slug));
};

/** The group holding `file`. */
const holderOf = async (vfs: NodeVFS, file: string): Promise<Group> => (await groups(vfs)).find((group) => group.members.includes(file))!;

/** Every staged file is in exactly one group. */
const assertPartition = async (vfs: NodeVFS, files: string[]) => {
  const members = (await groups(vfs)).flatMap((group) => group.members);
  assertEquals(members.sort(), [...files].sort());
};

Deno.test({ name: 'the grouping verbs, as the inbox owner', sanitizeResources: false, sanitizeOps: false }, async (t) => {
  const { vfs } = await testCtx.setup();
  const admin: ShellClient = await testCtx.server.createShellClient();
  const clients: ShellClient[] = [admin];
  const cmd = testCommands(admin);
  try {
    await cmd.shouldSucceed('user-create anna --uid 3400');
    await cmd.shouldSucceed('user-passwd anna --new-password secret1');
    await cmd.shouldSucceed('staging init --user anna');
    const anna = await testCtx.server.createShellClient({ username: 'anna', password: 'secret1' });
    clients.push(anna);
    const asAnna = testCommands(anna);
    await asAnna.shouldSucceed(`mkdir -p ${BATCH}`);
    const home = await vfs.get(ADMIN_ACCESS, '/home/anna');
    const owner = { uid: home.props.uid, gid: home.props.gid };
    const edit = (line: string) => anna.execJson<StagingEditResult>(`staging ${line}`);
    /** The organizer, as the service runs it: as the administrator. */
    const organize = async () => {
      const [result] = (await admin.execJson<StagingOrganizeReport>('staging organize --user anna')).results;
      assertEquals(result.error, undefined);
      return result;
    };

    // Ten quiet days of one photo each; two busy Saturdays a week apart, the first in two halves of
    // the day; and a third, smaller, Saturday.
    const at = (day: string, hour: number, minute = 0) => `2019-${day}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00Z`;
    const photos: { name: string; at: string }[] = [
      ...Array.from({ length: 10 }, (_, d) => ({ name: `quiet-${d}.jpg`, at: at(`03-${String(d + 1).padStart(2, '0')}`, 12) })),
      ...Array.from({ length: 12 }, (_, i) => ({ name: `party-${String(i).padStart(2, '0')}.jpg`, at: at('05-11', 8 + Math.floor(i / 6) * 2, (i % 6) * 10) })),
      ...Array.from({ length: 8 }, (_, i) => ({ name: `market-${i}.jpg`, at: at('05-18', 9, i * 10) })),
      ...Array.from({ length: 6 }, (_, i) => ({ name: `walk-${i}.jpg`, at: at('05-25', 14, i * 10) })),
    ];
    await vfs.createTree(
      ADMIN_ACCESS,
      BATCH,
      photos.map((photo) => ({
        type: 'file',
        name: photo.name,
        props: { uid: owner.uid, gid: owner.gid, mode: 0o640 },
        attrs: {
          mimetype: 'image/jpeg',
          size: 1000,
          takenAt: photo.at.replace('Z', ''),
          takenAtUtc: photo.at,
          indexedAt: '2026-10-18T00:00:00Z',
          facesAt: '2026-10-18T00:00:00Z',
        },
      })),
    );
    const files = photos.map((photo) => `${BATCH}/${photo.name}`);
    const party = files.filter((file) => file.includes('/party-'));
    const market = files.filter((file) => file.includes('/market-'));
    const walk = files.filter((file) => file.includes('/walk-'));
    const quiet = files.filter((file) => file.includes('/quiet-'));
    await organize();

    await t.step("the organizer's groups are hers, private, and every photo is in one", async () => {
      await assertPartition(vfs, files);
      for (const group of await groups(vfs)) {
        const node = await vfs.get(ADMIN_ACCESS, group.path);
        assertEquals([node.props.uid, node.props.gid, node.props.mode & 0o777], [owner.uid, owner.gid, 0o700]);
      }
      assertEquals((await holderOf(vfs, party[0])).members, party);
      assertEquals((await holderOf(vfs, quiet[0])).meta.key, 'loose:2019');
    });

    let splitEntry = '';
    await t.step('she splits the party where its afternoon begins, and the split lasts through two runs', async () => {
      const group = await holderOf(vfs, party[0]);
      const result = await edit(`split ${group.slug} --at ${party[6]} --expect ${group.meta.memberKey}`);
      assertEquals([result.groupsCreated.length, result.groupsChanged, result.changed], [1, [group.path], []]);
      splitEntry = result.journal!;
      const created = await vfs.get(ADMIN_ACCESS, result.groupsCreated[0]);
      assertEquals([created.props.uid, created.props.mode & 0o777], [owner.uid, 0o700]);
      for (let run = 0; run < 2; run++) {
        await organize();
        assertEquals((await holderOf(vfs, party[0])).members, party.slice(0, 6));
        assertEquals((await holderOf(vfs, party[6])).members, party.slice(6));
        await assertPartition(vfs, files);
      }
    });

    await t.step('she says the market is not a group: its photos go to Everyday, and stay there through two runs', async () => {
      const group = await holderOf(vfs, market[0]);
      assertEquals(group.meta.kind, 'event');
      const result = await edit(`delete ${group.slug}`);
      assertEquals(result.groupsRemoved, [group.path]);
      assertEquals((await holderOf(vfs, market[0])).meta.key, 'loose:2019');
      for (let run = 0; run < 2; run++) {
        await organize();
        assertEquals((await holderOf(vfs, market[0])).meta.key, 'loose:2019');
        await assertPartition(vfs, files);
      }
    });

    await t.step('undoing the split gives the party back whole, and the next run does not split it again', async () => {
      const undone = await anna.execJson<StagingUndoResult>(`staging undo ${splitEntry}`);
      assertEquals(undone.undone, [splitEntry]);
      assertEquals((await holderOf(vfs, party[0])).members, party);
      await assertPartition(vfs, files);
      await organize();
      assertEquals((await holderOf(vfs, party[0])).members, party);
    });

    await t.step('split at the front of a stack takes the shots before it in the stack along; at a folded photo it cuts there', async () => {
      const group = await holderOf(vfs, party[0]);
      const stackOf = async (from: number, to: number, front: number) => {
        await cmd.shouldSucceed(`album-stack stack ${group.path} ${party.slice(from, to).join(' ')}`);
        await cmd.shouldSucceed(`album-stack front ${group.path} ${party[front]}`);
      };
      await cmd.shouldSucceed(`album-stack refresh ${group.path}`);
      await stackOf(5, 9, 7);
      const atFront = await edit(`split ${group.slug} --at ${party[7]}`);
      assertEquals((await holderOf(vfs, party[4])).members, party.slice(0, 5));
      assertEquals((await holderOf(vfs, party[7])).members, party.slice(5));
      await organize();
      assertEquals((await holderOf(vfs, party[7])).members, party.slice(5));
      await anna.execJson<StagingUndoResult>(`staging undo ${atFront.journal}`);

      const atFolded = await edit(`split ${group.slug} --at ${party[6]}`);
      assertEquals((await holderOf(vfs, party[6])).members, party.slice(6));
      await anna.execJson<StagingUndoResult>(`staging undo ${atFolded.journal}`);

      await stackOf(0, 3, 2);
      await asAnna.shouldFailWith(`staging split ${group.slug} --at ${party[2]}`, 'holds the first member');
      assertEquals((await holderOf(vfs, party[0])).members, party);
    });

    await t.step('what a person chose about a stack goes with its photos into the group that takes them, and back with undo', async () => {
      const idOf = new Map<string, string>();
      for (const file of files) idOf.set((await vfs.get(ADMIN_ACCESS, file)).id, file);
      /** The stacks the group holding `file` shows once refreshed: each with its front, and the photos kept apart. */
      const stacksAt = async (file: string) => {
        const { path } = await holderOf(vfs, file);
        const read = async () => {
          const stacks = parseAlbumMediaStacks((await vfs.get<Record<string, unknown>>(ADMIN_ACCESS, path)).attrs[MEDIA_STACKS_ATTR]);
          return {
            stacks: (stacks?.groups ?? []).map((group) => ({ front: idOf.get(group.frontId), photos: group.memberIds.map((id) => idOf.get(id)) })),
            apart: (stacks?.excludedIds ?? []).map((id) => idOf.get(id)),
          };
        };
        await cmd.shouldSucceed(`album-stack refresh ${path}`);
        return await read();
      };
      const undo = (result: StagingEditResult) => anna.execJson<StagingUndoResult>(`staging undo ${result.journal}`);
      const made = { stacks: [{ front: party[8], photos: party.slice(6, 10) }], apart: [party[11]] };
      const none = { stacks: [], apart: [] };
      const [group, walkGroup] = [await holderOf(vfs, party[0]), await holderOf(vfs, walk[0])];

      await cmd.shouldSucceed(`album-stack unstack ${group.path} ${party[0]}`);
      await cmd.shouldSucceed(`album-stack unstack ${group.path} ${party[7]}`);
      await cmd.shouldSucceed(`album-stack stack ${group.path} ${party.slice(6, 10).join(' ')}`);
      await cmd.shouldSucceed(`album-stack front ${group.path} ${party[8]}`);
      await cmd.shouldSucceed(`album-stack separate ${group.path} ${party[11]}`);
      assertEquals(await stacksAt(party[0]), made);

      // Split off.
      const split = await edit(`split ${group.slug} --at ${party[6]}`);
      assertEquals(await stacksAt(party[6]), made);
      assertEquals(await stacksAt(party[0]), none);
      // Merged back.
      const merged = await edit(`merge ${group.slug} ${(await holderOf(vfs, party[6])).slug}`);
      assertEquals(await stacksAt(party[0]), made);
      await undo(merged);
      assertEquals(await stacksAt(party[6]), made);
      assertEquals(await stacksAt(party[0]), none);
      await undo(split);
      assertEquals(await stacksAt(party[0]), made);

      // Into a group that is there, and into a new one.
      for (const verb of [`regroup ${walkGroup.slug}`, 'regroup --new']) {
        const moved = await edit(`${verb} ${party.slice(6).join(' ')}`);
        assertEquals(await stacksAt(party[6]), made);
        assertEquals(await stacksAt(party[0]), none);
        await undo(moved);
        assertEquals(await stacksAt(party[0]), made);
        assertEquals((await holderOf(vfs, walk[0])).members, walk);
      }

      // One photo of the stack moved: the stack stays with the others, and is whole again with undo.
      const one = await edit(`regroup ${walkGroup.slug} ${party[8]}`);
      assertEquals(await stacksAt(walk[0]), none);
      assertEquals(await stacksAt(party[0]), { ...made, stacks: [{ front: party[6], photos: [party[6], party[7], party[9]] }] });
      await undo(one);
      assertEquals(await stacksAt(party[0]), made);

      // Not a group: into the lane.
      const deleted = await edit(`delete ${group.slug}`);
      assertEquals(await stacksAt(party[6]), made);
      await undo(deleted);
      assertEquals(await stacksAt(party[0]), made);
      assertEquals(await stacksAt(quiet[0]), none);
      assertEquals((await holderOf(vfs, party[0])).members, party);
      await assertPartition(vfs, files);
    });

    await t.step('she moves a quiet day into the walk, and it stays with it', async () => {
      const walkGroup = await holderOf(vfs, walk[0]);
      const result = await edit(`regroup ${walkGroup.slug} ${quiet[9]}`);
      assertEquals(result.groupsChanged.includes(walkGroup.path), true);
      assertEquals((await holderOf(vfs, quiet[9])).slug, walkGroup.slug);
      await organize();
      assertEquals((await holderOf(vfs, quiet[9])).members, [...walk, quiet[9]].sort());
      await assertPartition(vfs, files);
    });

    await t.step('she lifts a quiet day out of Everyday as a group of its own, which lasts', async () => {
      const result = await edit(`regroup --new --name 'First swim' ${quiet[2]}`);
      assertEquals(result.groupsCreated.length, 1);
      const group = await holderOf(vfs, quiet[2]);
      assertEquals([group.name, group.members, group.meta.pinned, group.meta.nameLocked], ['First swim', [quiet[2]], undefined, true]);
      await organize();
      const after = await holderOf(vfs, quiet[2]);
      assertEquals([after.slug, after.name, after.members], [group.slug, 'First swim', [quiet[2]]]);
      await assertPartition(vfs, files);
    });

    await t.step('she merges the party and the walk, two weeks apart: one group, pinned, through a run', async () => {
      const [partyGroup, walkGroup] = [await holderOf(vfs, party[0]), await holderOf(vfs, walk[0])];
      const result = await edit(`merge ${partyGroup.slug} ${walkGroup.slug} --name 'Two Saturdays'`);
      assertEquals(result.groupsRemoved, [walkGroup.path]);
      const merged = await holderOf(vfs, walk[0]);
      assertEquals([merged.slug, merged.name, merged.meta.pinned, merged.members.length], [partyGroup.slug, 'Two Saturdays', true, party.length + walk.length + 1]);
      await organize();
      assertEquals((await holderOf(vfs, party[0])).members.length, party.length + walk.length + 1);
      await assertPartition(vfs, files);
      // Undone, both come back as they were.
      await anna.execJson<StagingUndoResult>(`staging undo ${result.journal}`);
      assertEquals((await holderOf(vfs, party[0])).members, party);
      assertEquals((await holderOf(vfs, walk[0])).members, [...walk, quiet[9]].sort());
    });

    await t.step('a merged group unpinned is the organizer’s again: the next run gives the walk back its own group', async () => {
      const [partyGroup, walkGroup] = [await holderOf(vfs, party[0]), await holderOf(vfs, walk[0])];
      const result = await edit(`merge ${partyGroup.slug} ${walkGroup.slug} --name 'Two Saturdays'`);
      const merged = await holderOf(vfs, walk[0]);
      assertEquals(merged.meta.pinned, true);
      // Its members changed while it was pinned, so its key no longer says what it holds.
      await vfs.update(ADMIN_ACCESS, merged.path, { attrs: { autoAlbum: { ...merged.meta, memberKey: '0000000000000000' } } });
      await edit(`pin ${merged.slug} --off`);
      assertEquals((await organize()).pinned, 0);
      assertEquals((await holderOf(vfs, party[0])).members, party);
      assertEquals((await holderOf(vfs, walk[0])).members, [...walk, quiet[9]].sort());
      await assertPartition(vfs, files);
      assertEquals(result.ok, true);
    });

    await t.step('she renames a group: the name lasts, its members stay the organizer’s; a pin holds both', async () => {
      const group = await holderOf(vfs, party[0]);
      await edit(`rename ${group.slug} 'Garden party'`);
      await organize();
      const renamed = await holderOf(vfs, party[0]);
      assertEquals([renamed.name, renamed.meta.nameLocked, renamed.meta.pinned], ['Garden party', true, undefined]);
      const pinned = await edit(`pin ${group.slug}`);
      assertEquals((await holderOf(vfs, party[0])).meta.pinned, true);
      await anna.execJson<StagingUndoResult>(`staging undo ${pinned.journal}`);
      assertEquals((await holderOf(vfs, party[0])).meta.pinned, undefined);
    });

    await t.step('an administrator names her group by slug with --user; she cannot name another inbox', async () => {
      const group = await holderOf(vfs, party[0]);
      await admin.execJson<StagingEditResult>(`staging pin ${group.slug} --user anna`);
      assertEquals((await holderOf(vfs, party[0])).meta.pinned, true);
      await admin.execJson<StagingEditResult>(`staging pin ${group.slug} --off --user anna`);
      assertEquals((await holderOf(vfs, party[0])).meta.pinned, false);
      await asAnna.shouldFailWith(`staging pin ${group.slug} --user admin`, 'cannot pin this staging album');
    });

    await t.step('a lane is not split, merged or deleted; a changed group is refused', async () => {
      const lane = await holderOf(vfs, quiet[0]);
      await asAnna.shouldFailWith(`staging delete ${lane.slug}`, 'a lane is not deleted');
      await asAnna.shouldFailWith(`staging split ${lane.slug} --at ${quiet[1]}`, 'a lane is not split');
      const party = await holderOf(vfs, `${BATCH}/party-00.jpg`);
      const refused = await edit(`split ${party.slug} --at ${BATCH}/party-06.jpg --expect 0000000000000000`);
      assertEquals([refused.journal, refused.changed], [null, [party.path]]);
    });

    await t.step('her journal lists the edits, and they count as neither filed nor discarded', async () => {
      const page = await anna.execJson<StagingJournalPage>('staging journal inbox --action edit');
      assert(page.entries.length >= 7);
      assertEquals(page.entries.find((entry) => entry.id === splitEntry)?.edit?.op, 'cut');
      assertEquals(page.totals, { filed: 0, discarded: 0 });
    });

    await t.step('an edit made while the organizer runs waits for it', async () => {
      const group = await holderOf(vfs, `${BATCH}/party-00.jpg`);
      const [, split] = await Promise.all([organize(), edit(`split ${group.slug} --at ${BATCH}/party-06.jpg`)]);
      assertEquals(split.groupsCreated.length, 1);
      await assertPartition(vfs, files);
      await organize();
      await assertPartition(vfs, files);
    });

    await t.step('merged back side by side, the halves stay one group without a pin', async () => {
      const [morning, afternoon] = [await holderOf(vfs, `${BATCH}/party-00.jpg`), await holderOf(vfs, `${BATCH}/party-06.jpg`)];
      assert(morning.slug !== afternoon.slug);
      await edit(`merge ${morning.slug} ${afternoon.slug}`);
      for (let run = 0; run < 2; run++) {
        await organize();
        const whole = await holderOf(vfs, `${BATCH}/party-00.jpg`);
        assertEquals([whole.members.length, whole.meta.pinned], [12, undefined]);
      }
      await assertPartition(vfs, files);
    });

    await t.step('a split, and a new group, made inside the merged group last through two runs, and go with undo', async () => {
      const sizesAfterTwoRuns = async (): Promise<number[][]> => {
        const seen: number[][] = [];
        for (let run = 0; run < 2; run++) {
          await organize();
          await assertPartition(vfs, files);
          const holders = await Promise.all(party.map((file) => holderOf(vfs, file)));
          seen.push([...new Map(holders.map((group) => [group.path, group.members.length])).values()]);
        }
        return seen;
      };
      const whole = await holderOf(vfs, party[0]);
      const split = await edit(`split ${whole.slug} --at ${party[10]}`);
      assertEquals(await sizesAfterTwoRuns(), [[10, 2], [10, 2]]);
      const lifted = await edit(`regroup --new ${party.slice(2, 5).join(' ')}`);
      assertEquals(lifted.groupsCreated.length, 1);
      assertEquals(await sizesAfterTwoRuns(), [[2, 3, 5, 2], [2, 3, 5, 2]]);
      assertEquals((await holderOf(vfs, party[2])).members, party.slice(2, 5));
      await asAnna.shouldSucceed(`staging undo ${lifted.journal}`);
      assertEquals(await sizesAfterTwoRuns(), [[10, 2], [10, 2]]);
      await asAnna.shouldSucceed(`staging undo ${split.journal}`);
      assertEquals(await sizesAfterTwoRuns(), [[12], [12]]);

      // A split just after a photo moved in from the merged group cuts nothing there.
      const group = await edit(`regroup --new ${market.join(' ')}`);
      await edit(`pin ${group.groupsCreated[0].split('/').pop()}`);
      const moved = await edit(`regroup ${group.groupsCreated[0].split('/').pop()} ${party[5]}`);
      const halves = await edit(`split ${group.groupsCreated[0].split('/').pop()} --at ${market[0]}`);
      assertEquals(await sizesAfterTwoRuns(), [[11, 1], [11, 1]]);
      assertEquals((await holderOf(vfs, market[0])).members, market);
      for (const result of [halves, moved]) await asAnna.shouldSucceed(`staging undo ${result.journal}`);
      assertEquals(await sizesAfterTwoRuns(), [[12], [12]]);
    });

    await t.step('a new group of photos she once called not a group, or moved, lasts through two runs, and goes with undo', async () => {
      const lasts = async (members: string[]) => {
        for (let run = 0; run < 2; run++) {
          await organize();
          const group = await holderOf(vfs, members[0]);
          assertEquals([group.members, group.meta.pinned], [members, undefined]);
          await assertPartition(vfs, files);
        }
      };
      await edit(`delete ${(await holderOf(vfs, party[0])).slug}`);
      await organize();
      const everyday = await holderOf(vfs, party[0]);
      assertEquals(everyday.meta.kind, 'loose');
      const again = await edit(`regroup --new ${party.join(' ')}`);
      await lasts(party);
      await asAnna.shouldSucceed(`staging undo ${again.journal}`);
      await organize();
      assertEquals((await holderOf(vfs, party[0])).slug, everyday.slug);

      await edit(`regroup --new ${party.join(' ')}`);
      const other = await edit(`regroup --new ${quiet[0]}`);
      await lasts([quiet[0]]);
      const into = other.groupsCreated[0].split('/').pop();
      await edit(`regroup ${into} ${party.slice(0, 3).join(' ')}`);
      await lasts([...party.slice(0, 3), quiet[0]]);
      await edit(`regroup --new ${party.slice(0, 3).join(' ')}`);
      await lasts(party.slice(0, 3));
      await lasts([quiet[0]]);
      await lasts(party.slice(3));

      // A photo moved in and split off again: the group next to it in time, dismissed, stays so.
      await edit(`delete ${(await holderOf(vfs, party[3])).slug}`);
      await organize();
      await edit(`regroup ${(await holderOf(vfs, party[0])).slug} ${party[8]}`);
      await organize();
      await edit(`split ${(await holderOf(vfs, party[0])).slug} --at ${party[8]}`);
      for (let run = 0; run < 2; run++) {
        await organize();
        assertEquals((await holderOf(vfs, party[0])).members, party.slice(0, 3));
        assertEquals((await holderOf(vfs, party[8])).members, [party[8]]);
        assertEquals((await holderOf(vfs, party[3])).meta.kind, 'loose');
        await assertPartition(vfs, files);
      }
    });

    await t.step('a new group, or a merge, with photos of a named folder or a screenshot is pinned, and lasts through two runs', async () => {
      const add = async (dir: string, names: string[], day: string, hour: number): Promise<string[]> => {
        await asAnna.shouldSucceed(`mkdir -p '${dir}'`);
        await vfs.createTree(
          ADMIN_ACCESS,
          dir,
          names.map((name, i) => ({
            type: 'file',
            name,
            props: { uid: owner.uid, gid: owner.gid, mode: 0o640 },
            attrs: {
              mimetype: name.endsWith('.png') ? 'image/png' : 'image/jpeg',
              size: 1000,
              takenAt: at(day, hour, i * 5).replace('Z', ''),
              takenAtUtc: at(day, hour, i * 5),
              indexedAt: '2026-10-18T00:00:00Z',
              facesAt: '2026-10-18T00:00:00Z',
            },
          })),
        );
        return names.map((name) => `${dir}/${name}`);
      };
      const numbered = (stem: string, count: number) => Array.from({ length: count }, (_, i) => `${stem}-${i}.jpg`);
      const sail = await add(`${BATCH}/Sailing with Anna`, numbered('sail', 6), '07-06', 10);
      const picnic = await add(BATCH, ['Screenshot_1.png', ...numbered('picnic', 8)], '08-10', 12);
      const fair = await add(BATCH, numbered('fair', 8), '08-24', 12);
      const all = [...files, ...sail, ...picnic, ...fair];
      const lasts = async (...expected: string[][]) => {
        for (let run = 0; run < 2; run++) {
          await organize();
          for (const members of expected) assertEquals((await holderOf(vfs, members[0])).members, members.toSorted());
          await assertPartition(vfs, all);
        }
      };
      const pinnedOf = async (file: string) => (await holderOf(vfs, file)).meta.pinned;
      await organize();
      assertEquals([(await holderOf(vfs, sail[0])).meta.kind, (await holderOf(vfs, picnic[0])).meta.kind], ['seed', 'clutter']);

      // Three of the folder's six; then both halves of them, as a split leaves them.
      const three = await edit(`regroup --new ${sail.slice(0, 3).map((file) => `'${file}'`).join(' ')}`);
      assertEquals(await pinnedOf(sail[0]), true);
      await lasts(sail.slice(0, 3), sail.slice(3));
      const halves = await edit(`split ${three.groupsCreated[0].split('/').pop()} --at '${sail[1]}'`);
      await lasts([sail[0]], sail.slice(1, 3), sail.slice(3));
      await asAnna.shouldSucceed(`staging undo ${halves.journal}`);
      await asAnna.shouldSucceed(`staging undo ${three.journal}`);
      await lasts(sail);

      // Most of the folder: the rest are too few for a named folder's group, and what leaves the new group would make it one again.
      await edit(`regroup --new ${sail.slice(0, 4).map((file) => `'${file}'`).join(' ')}`);
      await lasts(sail.slice(0, 4));
      const four = await holderOf(vfs, sail[0]);
      const two = await edit(`regroup --new ${sail.slice(4).map((file) => `'${file}'`).join(' ')}`);
      await lasts(sail.slice(0, 4), sail.slice(4));
      await edit(`pin ${four.slug} --off`);
      await lasts(sail.slice(4), sail.slice(0, 4));
      await asAnna.shouldSucceed(`staging undo ${two.journal}`);
      await lasts(sail);
      await edit(`regroup --new ${sail.slice(0, 4).map((file) => `'${file}'`).join(' ')}`);
      await lasts(sail.slice(0, 4));
      await edit(`regroup --new ${sail.slice(0, 2).map((file) => `'${file}'`).join(' ')}`);
      await lasts(sail.slice(0, 2), sail.slice(2, 4));

      // A screenshot and the photos after it.
      await edit(`regroup --new ${picnic.slice(0, 4).join(' ')}`);
      assertEquals(await pinnedOf(picnic[0]), true);
      await lasts(picnic.slice(0, 4));

      // A group she added a photo to by hand, split before the organizer saw it.
      const byHand = await holderOf(vfs, fair[0]);
      await asAnna.shouldSucceed(`ln -s ${quiet[5]} ${byHand.path}/by-hand.jpg`);
      const parted = await edit(`split ${byHand.slug} --at ${fair[4]}`);
      assertEquals([await pinnedOf(fair[0]), await pinnedOf(fair[4])], [true, true]);
      await asAnna.shouldSucceed(`staging undo ${parted.journal}`);
      await asAnna.shouldSucceed(`rm ${byHand.path}/by-hand.jpg`);
      await organize();

      // Photos of a named folder moved into a group, then made a group of their own.
      const swim = await add(`${BATCH}/Swimming school`, numbered('swim', 6), '09-07', 10);
      all.push(...swim);
      await organize();
      await edit(`regroup ${(await holderOf(vfs, fair[0])).slug} ${swim.slice(0, 2).map((file) => `'${file}'`).join(' ')}`);
      await lasts([...fair, ...swim.slice(0, 2)], swim.slice(2));
      await edit(`regroup --new ${swim.slice(0, 2).map((file) => `'${file}'`).join(' ')}`);
      await lasts(swim.slice(0, 2), fair, swim.slice(2));

      // A folder's group merged with the one beside it in time.
      const race = await add(BATCH, numbered('race', 8), '09-21', 10);
      all.push(...race);
      await organize();
      await edit(`merge ${(await holderOf(vfs, race[0])).slug} ${(await holderOf(vfs, swim[2])).slug}`);
      assertEquals(await pinnedOf(race[0]), true);
      await lasts([...race, ...swim.slice(2)]);
    });
  } finally {
    for (const client of clients) client.close();
    await testCtx.teardown();
  }
});
