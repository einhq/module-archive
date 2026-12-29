/**
 * What happens between a filing and its undo by the audit trail: the album is deleted or shared
 * otherwise while the undo is cut off, a newer filing deletes the group, a refresh drops a stack, a face
 * is found in a photo, a photo is filed again, the organizer runs. The files are back as they were, in
 * the groups they were in, and what is somebody's own choice since stays.
 */
import { ALBUMS_ROOT } from '@archive/paths';
import type { AlbumAddResult } from '@archive/media/api';
import { MEDIA_STACKS_ATTR, parseAlbumMediaStacks } from '@archive/media/media-stacks';
import type { StagingAcceptResult, StagingPromoteResult } from '@archive/staging/api';
import { type AutoAlbumMeta, COVER_LINK_NAME, isUserEdited } from '@archive/staging/auto-album';
import { assertEquals, assertStringIncludes } from '@std/assert';
import { ADMIN_ACCESS } from '@ein/testing';
import { stoppedAfter } from './audited-store.ts';
import { listing, makeGroup, readMembers, stagePhotos } from './decisions-fixture.ts';
import { BATCH, GROUPS, type Library, STAGING, withLibrary } from './trail-fixture.ts';

/** Whether the organizer still takes the group at `path` for its own, how many members it says it has, and which. */
const groupAt = async ({ vfs }: Library, path: string) => {
  const { attrs } = await vfs.get<{ autoAlbum: AutoAlbumMeta }>(ADMIN_ACCESS, path);
  const members = (await readMembers(vfs, path)).toSorted();
  const ids = await Promise.all(members.map(async (member) => (await vfs.get(ADMIN_ACCESS, member)).id));
  return { isEdited: isUserEdited(attrs, ids), count: attrs.autoAlbum.memberCount, isPinned: attrs.autoAlbum.pinned === true, members };
};

Deno.test({ name: 'what happened between a filing and its undo', sanitizeResources: false, sanitizeOps: false }, (t) =>
  withLibrary(async (library) => {
    const { vfs, admin, anna, cmd, asAnna, owner, lake, folder, lakes, state, undo } = library;
    const album = `${ALBUMS_ROOT}/Harbour`;
    const openAlbum = () => asAnna.shouldSucceed(`mknode -t album ${album} && access-set ${album} --mode=0755 -m g:users:rx`);
    const add = async (files: string[], to = album, by = anna) => (await by.execJson<AlbumAddResult>(`album add ${to} ${files.join(' ')}`)).journal![0];
    const own = (members: string[]) => ({ isEdited: false, count: members.length, isPinned: false, members: members.toSorted() });

    for (
      const [what, change] of [
        ['deleted', () => cmd.shouldSucceed(`rm -r ${album}`)],
        ['shared with nobody', () => asAnna.shouldSucceed(`access-set ${album} -b --mode=0700`)],
      ] as const
    ) {
      await t.step(`an undo cut off gives the sharing back though the album was ${what} before it was run again`, async () => {
        const before = await state();
        for (let after = 1;; after++) {
          await openAlbum();
          const entry = await add([lake[0], lake[1], folder]);
          const made = await stoppedAfter(vfs, after, () => undo(entry));
          // Deleting the album would take what is still in it along.
          const isBack = await vfs.exists(ADMIN_ACCESS, lake[0]) && await vfs.exists(ADMIN_ACCESS, folder);
          if (isBack) await change();
          const { failed } = await undo(entry).catch(() => ({ failed: [] }));
          assertEquals(failed, [], `stopped after ${after}`);
          if (await vfs.exists(ADMIN_ACCESS, album)) await cmd.shouldSucceed(`rm -r ${album}`);
          assertEquals(await state(), before, `stopped after ${after}`);
          if (made < after) break;
        }
      });
    }
    await openAlbum();

    await t.step('a proposal accepted is undone, and the group proposes the same again', async () => {
      const before = await state();
      const { journal } = await anna.execJson<StagingAcceptResult>('staging accept 2019-06-14 --confidence low');
      assertEquals(await vfs.exists(ADMIN_ACCESS, lakes), false);
      assertEquals((await undo(journal[0])).failed, []);
      assertEquals(await state(), { ...before, library: ['Harbour'] });
      assertEquals((await vfs.get<Record<string, unknown>>(ADMIN_ACCESS, lakes)).attrs.stagingMatches, { memberKey: 'x', matches: [] });
    });

    await t.step('the older of two filings is undone though the newer deleted the group, which then takes the rest', async () => {
      const path = `${GROUPS}/2019-07-01`;
      const wood = await stagePhotos(vfs, BATCH, 'wood', 3, owner);
      await makeGroup(vfs, path, 'Wood', wood, owner);
      const first = await add([wood[0]]);
      const second = await add(wood.slice(1));
      assertEquals(await vfs.exists(ADMIN_ACCESS, path), false);
      assertEquals((await undo(first)).failed, []);
      assertEquals(await groupAt(library, path), own([wood[0]]));
      assertEquals((await undo(second)).failed, []);
      assertEquals(await groupAt(library, path), own(wood));
      assertEquals((await listing(vfs, GROUPS)).filter((row) => row.name.startsWith('2019-07-01')).length, 1);
    });

    await t.step('a stack made by hand comes back though the group was refreshed without its photos, however large the manifest', async () => {
      const path = `${GROUPS}/2019-07-02`;
      const moss = await stagePhotos(vfs, BATCH, 'moss', 12, owner);
      await makeGroup(vfs, path, 'Moss', moss, owner);
      await cmd.shouldSucceed(`album-stack refresh ${path} && album-stack stack ${path} ${moss.slice(0, 3).join(' ')} && album-stack front ${path} ${moss[1]}`);
      const chosen = async () => {
        const stacks = parseAlbumMediaStacks((await vfs.get<Record<string, unknown>>(ADMIN_ACCESS, path)).attrs[MEDIA_STACKS_ATTR])!;
        return stacks.groups.map((group) => [group.frontId, ...group.memberIds]);
      };
      const before = await chosen();
      assertEquals(before.length, 1);
      const entry = await add([moss[0], moss[1], moss[5]]);
      await cmd.shouldSucceed(`album-stack refresh ${path}`);
      assertEquals(await chosen(), []);
      assertEquals((await undo(entry)).failed, []);
      assertEquals([await chosen(), await groupAt(library, path)], [before, own(moss)]);

      // A manifest the trail keeps only the size of.
      const node = await vfs.get<Record<string, unknown>>(ADMIN_ACCESS, path);
      const large = {
        ...node.attrs[MEDIA_STACKS_ATTR] as Record<string, unknown>,
        excludedIds: Array.from({ length: 400 }, (_, i) => `01HZXY7Z9ABCDEFG8JKMNP${String(i).padStart(4, '0')}`),
      };
      await vfs.update(ADMIN_ACCESS, path, { attrs: { [MEDIA_STACKS_ATTR]: large } });
      const again = await add(moss);
      assertEquals(await vfs.exists(ADMIN_ACCESS, path), false);
      assertEquals((await undo(again)).failed, []);
      assertEquals(await chosen(), before);
    });

    await t.step('what was made under a photo since is whose the photo is', async () => {
      const [dawn] = await stagePhotos(vfs, BATCH, 'dawn', 1, owner);
      const { album: made, journal } = await (async () => {
        await makeGroup(vfs, `${GROUPS}/2019-07-03`, 'Dawn', [dawn], owner);
        return await anna.execJson<StagingPromoteResult>('staging promote 2019-07-03');
      })();
      const filed = `${made!.path}/files/dawn-0.jpg`;
      const { uid: archive } = (await vfs.get(ADMIN_ACCESS, filed)).props;
      assertEquals(archive, 3300);
      const shared = { uid: archive, gid: 1002, mode: 0o755 };
      await vfs.createTree(ADMIN_ACCESS, filed, [{
        type: 'directory',
        name: 'faces',
        props: shared,
        children: [{ type: 'file', name: 'face-0', props: { ...shared, mode: 0o644 } }],
      }]);
      // One somebody closed is theirs, and so is one brought there from elsewhere.
      await vfs.createTree(ADMIN_ACCESS, filed, [{ type: 'file', name: 'note', props: { ...shared, mode: 0o644 } }]);
      await cmd.shouldSucceed(
        `chmod 0600 ${filed}/note && echo x > ${ALBUMS_ROOT}/brought && chown archive ${ALBUMS_ROOT}/brought && mv ${ALBUMS_ROOT}/brought ${filed}/brought`,
      );
      assertEquals((await undo(journal!, admin)).failed, []);
      const propsOf = async (path: string) => {
        const { uid, gid, mode } = (await vfs.get(ADMIN_ACCESS, path)).props;
        return [uid, gid, mode & 0o777];
      };
      assertEquals(await propsOf(`${dawn}/faces`), [owner.uid, owner.gid, 0o750]);
      assertEquals(await propsOf(`${dawn}/faces/face-0`), [owner.uid, owner.gid, 0o640]);
      assertEquals([await propsOf(`${dawn}/note`), (await propsOf(`${dawn}/brought`))[0]], [[archive, 1002, 0o600], archive]);
      await cmd.shouldSucceed(`rm -r ${dawn} && rm -r ${GROUPS}/2019-07-03`);
    });

    await t.step("the group's key and count say what it holds, a photo with the album's own sharing among them", async () => {
      const path = `${GROUPS}/2019-07-04`;
      await asAnna.shouldSucceed(`mkdir ${BATCH}/fern`);
      const fern = await stagePhotos(vfs, `${BATCH}/fern`, 'fern', 2, owner);
      const [bark] = await stagePhotos(vfs, BATCH, 'bark', 1, owner);
      await asAnna.shouldSucceed(`access-set ${fern[0]} --reference ${album}`);
      await makeGroup(vfs, path, 'Fern', [...fern, bark], owner);
      assertEquals((await undo(await add([`${BATCH}/fern`]))).failed, []);
      assertEquals(await groupAt(library, path), own([...fern, bark]));
    });

    await t.step('and when a photo is filed again before an undo that was cut off is run again', async () => {
      const path = `${GROUPS}/2019-07-05`;
      const reed = await stagePhotos(vfs, BATCH, 'reed', 4, owner);
      await makeGroup(vfs, path, 'Reed', reed, owner);
      for (let after = 1;; after++) {
        const entry = await add(reed.slice(0, 2));
        const made = await stoppedAfter(vfs, after, () => undo(entry));
        const isBack = await vfs.exists(ADMIN_ACCESS, reed[0]) && await vfs.exists(ADMIN_ACCESS, reed[1]);
        const again = isBack ? await add([reed[0]]) : undefined;
        await undo(entry).catch(() => undefined);
        if (again) assertEquals(await groupAt(library, path), own(reed.slice(1)), `stopped after ${after}`);
        // Filed again while it was in no group, it comes back to none.
        if (again) assertEquals((await undo(again)).failed, []);
        const { members } = await groupAt(library, path);
        assertEquals(await groupAt(library, path), own(members), `stopped after ${after}`);
        assertEquals(reed.filter((photo) => !members.includes(photo)).every((photo) => photo === reed[0]), true);
        await makeGroup(vfs, path, 'Reed', reed, owner);
        if (made < after) break;
      }
    });

    await t.step('and when promote --except pinned it and another filing took from it since', async () => {
      const path = `${GROUPS}/2019-07-06`;
      const sand = await stagePhotos(vfs, BATCH, 'sand', 4, owner);
      await makeGroup(vfs, path, 'Sand', sand, owner);
      const { journal } = await anna.execJson<StagingPromoteResult>(`staging promote 2019-07-06 --into ${album} --except ${sand[2]} --except ${sand[3]}`);
      assertEquals((await groupAt(library, path)).isPinned, true);
      const later = await add([sand[2]]);
      assertEquals((await undo(journal!)).failed, []);
      assertEquals(await groupAt(library, path), own([sand[0], sand[1], sand[3]]));
      assertEquals((await undo(later)).failed, []);
      assertEquals(await groupAt(library, path), { ...own(sand), isPinned: false });
    });

    await t.step('the album does not keep a cover that is back in staging, and keeps any other', async () => {
      const [dusk] = await stagePhotos(vfs, BATCH, 'dusk', 1, owner);
      const [stay] = await stagePhotos(vfs, album, 'stay', 1, owner);
      const cover = `${album}/${COVER_LINK_NAME}`;
      const entry = await add([dusk]);
      await asAnna.shouldSucceed(`album set ${album} cover ${album}/dusk-0.jpg`);
      assertEquals((await undo(entry)).failed, []);
      assertEquals(await vfs.exists(ADMIN_ACCESS, cover, { follow: false }), false);
      const again = await add([dusk]);
      await asAnna.shouldSucceed(`album set ${album} cover ${stay}`);
      assertEquals((await undo(again)).failed, []);
      assertEquals((await vfs.get(ADMIN_ACCESS, cover, { follow: false })).props.softlink, stay);
    });

    await t.step('an album with something else in it stays, its group made again beside it, and who only looks at it does not undo it', async () => {
      const before = await state();
      const { album: made, journal } = await anna.execJson<StagingPromoteResult>('staging promote 2019-06-14');
      await cmd.shouldSucceed(`echo x > ${made!.path}/files/guest.jpg && chmod 0644 ${made!.path}/files/guest.jpg`);
      assertStringIncludes((await anna.exec(`staging undo ${journal}`)).error ?? '', 'you may only look at');
      assertEquals((await undo(journal!, admin)).failed, []);
      const now = await state();
      assertEquals([now.inbox, now.under, now.groups, now.members], [before.inbox, before.under, before.groups, before.members]);
      assertEquals([(await listing(vfs, `${made!.path}/files`)).map((row) => row.name), (await vfs.get(ADMIN_ACCESS, made!.path)).props.uid], [['guest.jpg'], 3300]);
      await cmd.shouldSucceed(`rm -r ${made!.path}`);
    });

    await t.step('a filing into an album on another mount is refused, saying so, with nothing changed', async () => {
      const [far] = await stagePhotos(vfs, BATCH, 'far', 1, owner);
      const disk = `${ALBUMS_ROOT}/Disk`;
      await cmd.shouldSucceed(`mkdir -p ${disk} && mount ${disk} memory && chmod 0777 ${disk}`);
      await asAnna.shouldSucceed(`mknode -t album ${disk}/Far && access-set ${disk}/Far --group=users`);
      const entry = await add([far], `${disk}/Far`);
      assertEquals(await vfs.exists(ADMIN_ACCESS, far), false);
      assertStringIncludes((await anna.exec(`staging undo ${entry}`)).error ?? '', 'its files went to other storage');
      assertEquals([await vfs.exists(ADMIN_ACCESS, far), await vfs.exists(ADMIN_ACCESS, `${disk}/Far/far-0.jpg`)], [false, true]);
    });

    await t.step('the entry itself is not believed, and it gives a member nothing', async () => {
      const [mine] = await stagePhotos(vfs, BATCH, 'mine', 1, owner);
      const [theirs] = await stagePhotos(vfs, album, 'theirs', 1, { uid: 3300, gid: owner.gid });
      await cmd.shouldSucceed(`chmod 0666 ${theirs}`);
      const before = (await vfs.get(ADMIN_ACCESS, theirs)).props;
      const entry = await add([mine]);
      const move = { id: (await vfs.get(ADMIN_ACCESS, theirs)).id, from: `${BATCH}/theirs-0.jpg`, to: theirs, mode: 0o600, gid: owner.gid };
      await asAnna.shouldSucceed(`echo '${JSON.stringify({ kind: 'filed', moves: [move], groups: [] })}' > ${STAGING}/journal/${entry}`);
      assertEquals((await undo(entry)).failed, []);
      assertEquals([await vfs.exists(ADMIN_ACCESS, mine), (await vfs.get(ADMIN_ACCESS, theirs)).props], [true, before]);
    });

    await t.step('many photos, each with a finding of its own, go back in a few writes, from an album renamed since too', async () => {
      const kelp = await stagePhotos(vfs, BATCH, 'kelp', 60, owner);
      for (const [i, photo] of kelp.entries()) {
        await vfs.update(ADMIN_ACCESS, photo, { attrs: { duplicate: { checksum: `c${i}`, copies: [`${BATCH}/kelp-copy-${i}.jpg`], checkedAt: '2019-06-14T00:00:00Z' } } });
      }
      const attrsOf = async () => await Promise.all(kelp.map(async (photo) => (await vfs.get(ADMIN_ACCESS, photo)).attrs));
      const before = await attrsOf();
      const entry = await add(kelp);
      await cmd.shouldSucceed(`mv ${album} ${album}-2`);
      const writes = await stoppedAfter(vfs, Infinity, async () => assertEquals((await undo(entry)).failed, []));
      assertEquals(await attrsOf(), before);
      assertEquals(writes < 20, true, `${writes} writes`);
      await cmd.shouldSucceed(`mv ${album}-2 ${album}`);
    });

    await t.step('the organizer running meanwhile leaves each photo in one group, the one it was in', async () => {
      const peat = await stagePhotos(vfs, BATCH, 'peat', 4, owner, '2019-09-07');
      // Read by the pipelines, so the organizer groups them.
      for (const photo of peat) await vfs.update(ADMIN_ACCESS, photo, { attrs: { size: 1000, indexedAt: '2019-09-08T00:00:00Z', facesAt: '2019-09-08T00:00:00Z' } });
      const organize = () => cmd.shouldSucceed('staging organize --user anna');
      const holders = async () => {
        const holding: Record<string, string[]> = {};
        for (const { name } of await listing(vfs, GROUPS)) {
          const members = (await readMembers(vfs, `${GROUPS}/${name}`)).filter((member) => peat.includes(member));
          if (members.length > 0) holding[name] = members.toSorted();
        }
        return holding;
      };
      await organize();
      const before = await holders();
      assertEquals(Object.values(before), [peat]);
      for (let round = 0; round < 3; round++) {
        const entry = await add(peat);
        await organize();
        assertEquals(await holders(), {});
        const [{ failed }] = await Promise.all([undo(entry), organize(), organize()]);
        assertEquals([failed, await holders()], [[], before]);
        await organize();
        assertEquals(await holders(), before);
      }
    });
  }));
