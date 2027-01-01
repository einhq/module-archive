/**
 * The decisions as the inbox's owner makes them, not an administrator, with their entries as archive up to 0.22.23
 * wrote them, so that a filing or a discard is undone by its plan (`undoOlder`): Anna Andersson promotes,
 * discards and files her own organizer-made groups, lists her journal and undoes each
 * decision. A promote of a photo she may not move changes nothing; one that fails part-way leaves a
 * `partial` entry that undoes what it did. A group promoted to the library's default owner comes back
 * to her with its photos, which she can file again; a photo of a person she may only look at is filed
 * too; a photo she has hidden stays staged; a journal entry she writes herself is
 * undone with no more than her own authority.
 */
import { ALBUMS_ROOT } from '@archive/paths';
import type { AlbumAddResult, AlbumMoveResult, AlbumUndoResult } from '@archive/media/api';
import type {
  StagingAcceptResult,
  StagingDiscardResult,
  StagingInitAnswer,
  StagingJournalPage,
  StagingLinkRepairAnswer,
  StagingOwnerRepairAnswer,
  StagingPromoteResult,
  StagingUndoResult,
} from '@archive/staging/api';
import { type AutoAlbumMeta, COVER_LINK_NAME, memberKeyOf } from '@archive/staging/auto-album';
import { giveBack, recordFiled, recordOf } from '@archive/staging/ownership';
import { assertEquals, assertStringIncludes } from '@std/assert';
import { type Command, isHiddenMode, MODE_HIDDEN } from '@ein/client';
import { ADMIN_ACCESS, createTestContext, type ShellClient, testCommands } from '@ein/testing';
import { listing, makeGroup, readMembers, stagePhotos } from './decisions-fixture.ts';
import { decideAsOlderRelease } from './older-release.ts';

const testCtx = createTestContext({ modules: ['archive'] });

const STAGING = '/home/anna/staging';
const BATCH = `${STAGING}/files/inbox/upload-2019-06-14`;
const GROUPS = `${STAGING}/albums/inbox`;

Deno.test({ name: 'the inbox owner decides and undoes', sanitizeResources: false, sanitizeOps: false }, async (t) => {
  const { vfs } = await testCtx.setup();
  decideAsOlderRelease(vfs);
  const admin: ShellClient = await testCtx.server.createShellClient();
  const clients: ShellClient[] = [admin];
  const cmd = testCommands(admin);
  try {
    await cmd.shouldSucceed('group-exists users || group-create users --gid 1002');
    await cmd.shouldSucceed('user-create anna --uid 3400');
    await cmd.shouldSucceed('user-passwd anna --new-password secret1');
    await cmd.shouldSucceed('staging init --user anna');
    await cmd.shouldSucceed(`mkdir -p ${ALBUMS_ROOT} && chmod 777 ${ALBUMS_ROOT}`);
    const anna = await testCtx.server.createShellClient({ username: 'anna', password: 'secret1' });
    clients.push(anna);
    const asAnna = testCommands(anna);
    await asAnna.shouldSucceed(`mkdir -p ${BATCH}`);
    const home = await vfs.get(ADMIN_ACCESS, '/home/anna');
    const owner = { uid: home.props.uid, gid: home.props.gid };
    const undo = (id: string) => anna.execJson<StagingUndoResult>(`staging undo ${id}`);

    const lake = await stagePhotos(vfs, BATCH, 'lake', 3, owner);
    const pier = await stagePhotos(vfs, BATCH, 'pier', 2, owner);
    await makeGroup(vfs, `${GROUPS}/2019-06-14`, 'Lake weekend', lake, owner);
    await makeGroup(vfs, `${GROUPS}/2019-06-15`, 'Pier', pier, owner);

    await t.step('she promotes a group into a new album, and undoes it', async () => {
      const before = await listing(vfs, BATCH);
      const result = await anna.execJson<StagingPromoteResult>(`staging promote 2019-06-14 --name 'Lake weekend'`);
      assertEquals([result.moved, result.failed], [3, []]);
      const album = await vfs.get(ADMIN_ACCESS, `${ALBUMS_ROOT}/Lake_Weekend`);
      assertEquals(album.props.uid, 3400);
      const undone = await undo(result.journal!);
      assertEquals(undone.restoredFiles, 3);
      assertEquals(await listing(vfs, BATCH), before);
      const group = await vfs.get(ADMIN_ACCESS, `${GROUPS}/2019-06-14`);
      assertEquals([group.props.uid, group.props.gid, group.props.mode & 0o777], [3400, home.props.gid, 0o700]);
    });

    await t.step('she discards into her own trash, and undoes it', async () => {
      const result = await anna.execJson<StagingDiscardResult>('staging discard 2019-06-15');
      assertEquals(result.files, 2);
      assertEquals((await anna.execJson<{ id: string }[]>('trash list')).map((row) => row.id), result.batches);
      await undo(result.journal!);
      assertEquals(await readMembers(vfs, `${GROUPS}/2019-06-15`), pier);
    });

    await t.step('she files a staged photo with album add, and undoes it', async () => {
      const result = await anna.execJson<AlbumAddResult>(`album add ${ALBUMS_ROOT}/Lake ${lake[1]} --create --name Lake`);
      assertEquals(result.moved.length, 1);
      await anna.execJson<StagingUndoResult>(`staging undo ${result.journal!.join(' ')}`);
      assertEquals(await vfs.exists(ADMIN_ACCESS, lake[1]), true);
    });

    await t.step('a promote of photos she may not move is refused before anything changes', async () => {
      // Two of the members are in a folder she cannot take anything out of.
      const stuck = `${STAGING}/files/inbox/stuck`;
      await asAnna.shouldSucceed(`mkdir -p ${stuck}`);
      const held = await stagePhotos(vfs, stuck, 'held', 2, owner);
      await asAnna.shouldSucceed(`chmod 500 ${stuck}`);
      await makeGroup(vfs, `${GROUPS}/2019-06-17`, 'Stuck', [...held, lake[0]], owner);
      const entries = async () => (await anna.execJson<StagingJournalPage>('staging journal inbox')).entries.length;
      const before = await entries();
      for (const command of ['staging promote 2019-06-17 --name Stuck', 'staging accept 2019-06-17 --confidence low']) {
        await asAnna.shouldFailWith(command, `2 of 3 files cannot be moved, as you may not change ${stuck}`);
      }
      assertEquals([await vfs.exists(ADMIN_ACCESS, `${ALBUMS_ROOT}/Stuck`), await vfs.exists(ADMIN_ACCESS, lake[0]), await entries()], [false, true, before]);
      assertEquals((await readMembers(vfs, `${GROUPS}/2019-06-17`)).length, 3);
      await asAnna.shouldSucceed('staging delete 2019-06-17');
    });

    await t.step('a promote that fails part-way is partial, and its undo puts back what moved', async () => {
      const held = await stagePhotos(vfs, BATCH, 'held', 2, owner);
      await makeGroup(vfs, `${GROUPS}/2019-06-16`, 'Mixed', [...held, lake[0]], owner);
      // Shared with everyone, through a group that is not there: the photos move, and the sharing fails.
      await asAnna.shouldSucceed('config set CFG_USER_DEFAULT_ACCESS everyone');
      await vfs.rename(ADMIN_ACCESS, '/etc/groups', 'users', '/etc/groups', 'away');

      const promoted = await anna.exec(`staging promote 2019-06-16 --name Mixed`);
      assertEquals(promoted.success, false);
      await vfs.rename(ADMIN_ACCESS, '/etc/groups', 'away', '/etc/groups', 'users');
      await asAnna.shouldSucceed('config set CFG_USER_DEFAULT_ACCESS shared');
      const [entry] = (await anna.execJson<StagingJournalPage>('staging journal inbox')).entries;
      assertEquals([entry.action, entry.state, entry.files], ['promote', 'partial', 3]);
      assertEquals(await vfs.exists(ADMIN_ACCESS, lake[0]), false);

      const undone = await undo(entry.id);
      assertEquals([undone.undone, undone.restoredFiles, undone.failed], [[entry.id], 3, []]);
      assertEquals(await vfs.exists(ADMIN_ACCESS, lake[0]), true);
      const meta = (await vfs.get<{ autoAlbum: AutoAlbumMeta }>(ADMIN_ACCESS, `${GROUPS}/2019-06-16`)).attrs.autoAlbum;
      const members = await readMembers(vfs, `${GROUPS}/2019-06-16`);
      assertEquals(members.sort(), [...held, lake[0]].sort());
      assertEquals(meta.memberKey, memberKeyOf(await Promise.all(members.map(async (path) => (await vfs.get(ADMIN_ACCESS, path)).id))));
      assertEquals(meta.pinned, undefined);
    });

    await t.step("she cannot decide or read another inbox's journal", async () => {
      await asAnna.shouldFailWith('staging journal --user admin', "cannot access staging for 'admin'");
      await asAnna.shouldFail('staging promote /home/admin/staging/albums/inbox/2019-06-14');
    });

    await t.step('a group promoted to the default owner comes back to her as it was', async () => {
      await cmd.shouldSucceed('config set CFG_DEFAULT_ACCESS_OWNER admin');
      await cmd.shouldSucceed('config set CFG_DEFAULT_ACCESS_GROUP users');
      await cmd.shouldSucceed('config set CFG_DEFAULT_ACCESS_MODE 0770');
      const beach = await stagePhotos(vfs, BATCH, 'beach', 2, owner);
      await vfs.createTree(ADMIN_ACCESS, beach[0], [{
        type: 'directory',
        name: 'thumbnails',
        props: { ...owner, mode: 0o750 },
        children: [{ type: 'file', name: 'grid', props: { ...owner, mode: 0o640 } }],
      }]);
      await makeGroup(vfs, `${GROUPS}/2019-06-20`, 'Beach', beach, owner);
      const sharing = async (path: string) => {
        const { uid, gid, mode } = (await vfs.get(ADMIN_ACCESS, path)).props;
        return [uid, gid, mode & 0o077];
      };
      const result = await anna.execJson<StagingPromoteResult>(`staging promote 2019-06-20 --name Beach`);
      assertEquals((await vfs.get(ADMIN_ACCESS, `${ALBUMS_ROOT}/Beach`)).props.uid, 0);
      assertEquals((await undo(result.journal!)).failed, []);
      const group = await vfs.get(ADMIN_ACCESS, `${GROUPS}/2019-06-20`);
      assertEquals([group.props.uid, group.props.gid, group.props.mode & 0o777], [3400, home.props.gid, 0o700]);
      // The photos too, with what is stored under them, so she can file them again.
      for (const photo of beach) assertEquals(await sharing(photo), [3400, home.props.gid, 0o040]);
      assertEquals(await sharing(`${beach[0]}/thumbnails`), [3400, home.props.gid, 0o050]);
      assertEquals(await sharing(`${beach[0]}/thumbnails/grid`), [3400, home.props.gid, 0o040]);
      const again = await anna.execJson<StagingPromoteResult>(`staging promote 2019-06-20 --name 'Beach again' --access unshared`);
      assertEquals([again.moved, again.failed], [2, []]);
    });

    await t.step('an album she may only look at once it is made is undone while it is as she made it', async () => {
      await cmd.shouldSucceed('config set CFG_DEFAULT_ACCESS_MODE 0750');
      const ownerOf = async (path: string) => (await vfs.get(ADMIN_ACCESS, path)).props.uid;
      /** Promote a group `slug` of new photos, one with a thumbnail, as `name`; `flags` as given. */
      const promote = async (slug: string, name: string, flags = '') => {
        const photos = await stagePhotos(vfs, BATCH, name.toLowerCase(), 2, owner);
        await vfs.createTree(ADMIN_ACCESS, photos[0], [{ type: 'directory', name: 'thumbnails', props: { ...owner, mode: 0o750 } }]);
        await makeGroup(vfs, `${GROUPS}/${slug}`, name, photos, owner);
        const before = await listing(vfs, BATCH);
        const { journal } = await anna.execJson<StagingPromoteResult>(`staging promote ${slug} --name ${name} ${flags}`);
        assertEquals([await ownerOf(`${ALBUMS_ROOT}/${name}`), (await anna.exec(`mkdir ${ALBUMS_ROOT}/${name}/files/x`)).success], [0, false]);
        return { photos, before, journal: journal! };
      };
      const refused = async (journal: string, name: string) => {
        assertStringIncludes((await anna.exec(`staging undo ${journal}`)).error ?? '', `you may only look at ${ALBUMS_ROOT}/${name} now`);
        assertEquals(await ownerOf(`${ALBUMS_ROOT}/${name}`), 0);
      };

      const cliff = await promote('2019-07-01', 'Cliff');
      // The links to the labels she gave it are no change.
      await cmd.shouldSucceed(`mkdir ${ALBUMS_ROOT}/Cliff/relations`);
      // Nor is a neighbour in a series, which she may not write, or a note under a photo that is closed to her.
      await cmd.shouldSucceed(`mknode -t album ${ALBUMS_ROOT}/After && chmod 0750 ${ALBUMS_ROOT}/After && album set ${ALBUMS_ROOT}/Cliff next ${ALBUMS_ROOT}/After`);
      assertEquals(await vfs.exists(ADMIN_ACCESS, `${ALBUMS_ROOT}/After/previous`, { follow: false }), true);
      await cmd.shouldSucceed(`echo secret > ${ALBUMS_ROOT}/Cliff/files/cliff-1.jpg/note && chmod 600 ${ALBUMS_ROOT}/Cliff/files/cliff-1.jpg/note`);
      // Cut off once the photos have moved, it goes on where it was.
      await vfs.rename(ADMIN_ACCESS, `${ALBUMS_ROOT}/Cliff/files`, 'cliff-1.jpg', '/tmp', 'cliff-1.jpg');
      await refused(cliff.journal, 'Cliff');
      await vfs.rename(ADMIN_ACCESS, '/tmp', 'cliff-1.jpg', `${ALBUMS_ROOT}/Cliff/files`, 'cliff-1.jpg');
      await vfs.rename(ADMIN_ACCESS, `${ALBUMS_ROOT}/Cliff/files`, 'cliff-0.jpg', BATCH, 'cliff-0.jpg');
      await cmd.shouldSucceed(`chown anna ${ALBUMS_ROOT}/Cliff ${ALBUMS_ROOT}/Cliff/files ${ALBUMS_ROOT}/Cliff/files/cliff-1.jpg ${cliff.photos[0]}`);
      assertEquals((await undo(cliff.journal)).failed, []);
      assertEquals(await listing(vfs, BATCH), cliff.before);
      const note = await vfs.get(ADMIN_ACCESS, `${cliff.photos[1]}/note`);
      assertEquals([note.props.uid, note.props.mode & 0o777], [0, 0o600]);
      assertEquals(await vfs.exists(ADMIN_ACCESS, `${ALBUMS_ROOT}/After/previous`, { follow: false }), false);
      assertEquals([await ownerOf(`${cliff.photos[0]}/thumbnails`), await vfs.exists(ADMIN_ACCESS, `${ALBUMS_ROOT}/Cliff`)], [3400, false]);
      const group = await vfs.get(ADMIN_ACCESS, `${GROUPS}/2019-07-01`);
      assertEquals([group.props.uid, group.props.gid, group.props.mode & 0o777], [3400, home.props.gid, 0o700]);

      // One made as a node of its own, its group keeping a photo.
      const [kept] = await stagePhotos(vfs, BATCH, 'kept', 1, owner);
      await makeGroup(vfs, `${GROUPS}/2019-07-02`, 'Rock', [kept], owner);
      await cmd.shouldSucceed('user-create bella --uid 3700');
      const rock = await promote('2019-07-02', 'Rock', `--except ${kept}`);
      await cmd.shouldSucceed(`mknode -t person /archive/people/Rockhopper 2>/dev/null || (mkdir -p /archive/people && mknode -t person /archive/people/Rockhopper)`);
      await cmd.shouldSucceed(`relate ${ALBUMS_ROOT}/Rock /archive/people/Rockhopper about`);
      await cmd.shouldSucceed(`chown bella ${ALBUMS_ROOT}/Rock/relations`);
      assertEquals((await undo(rock.journal)).failed, []);
      assertEquals([await listing(vfs, BATCH), await vfs.exists(ADMIN_ACCESS, `${ALBUMS_ROOT}/Rock`)], [rock.before, false]);

      // Anything changed in it since makes it the library's, and changed back it is hers to undo.
      const reef = await promote('2019-07-03', 'Reef');
      const files = `${ALBUMS_ROOT}/Reef/files`;
      const changes: [string, string][] = [
        [`mv ${files}/reef-0.jpg ${ALBUMS_ROOT}/`, `mv ${ALBUMS_ROOT}/reef-0.jpg ${files}/`],
        [`mv ${files}/reef-0.jpg ${files}/better.jpg`, `mv ${files}/better.jpg ${files}/reef-0.jpg`],
        [`access-set ${files}/reef-0.jpg --mode 0700`, `access-set ${files}/reef-0.jpg --mode 0750`],
      ];
      for (const [change, back] of changes) {
        await cmd.shouldSucceed(change);
        await refused(reef.journal, 'Reef');
        assertEquals(await ownerOf(`${files}/reef-1.jpg`), 0);
        await cmd.shouldSucceed(back);
      }
      const hidden = await vfs.get(ADMIN_ACCESS, `${files}/reef-0.jpg`);
      await vfs.update(ADMIN_ACCESS, `${files}/reef-0.jpg`, { props: { mode: hidden.props.mode | MODE_HIDDEN } });
      await refused(reef.journal, 'Reef');
      await vfs.update({ ...ADMIN_ACCESS, seesHidden: true }, `${files}/reef-0.jpg`, { props: { mode: hidden.props.mode } });

      // A photo of someone else's in it is not hers, whatever a plan she writes herself says.
      const [theirs] = await stagePhotos(vfs, files, 'theirs', 1, { uid: 0, gid: home.props.gid });
      await refused(reef.journal, 'Reef');
      const saved = await anna.execJson<{ moves: unknown[]; group: { id: string } }>(`cat ${STAGING}/journal/${reef.journal}`);
      const write = (plan: unknown) => asAnna.shouldSucceed(`echo '${JSON.stringify(plan)}' > ${STAGING}/journal/${reef.journal}`);
      const move = { id: (await vfs.get(ADMIN_ACCESS, theirs)).id, from: `${BATCH}/theirs-0.jpg`, to: theirs, mode: 0o600, gid: home.props.gid };
      await write({ ...saved, moves: [...saved.moves, move] });
      await refused(reef.journal, 'Reef');
      await write(saved);
      await cmd.shouldSucceed(`rm ${theirs}`);

      // Nor is an album she did not make, and the record of who did is not hers to write.
      await cmd.shouldSucceed(`mknode -t album ${ALBUMS_ROOT}/Family && chmod 0755 ${ALBUMS_ROOT}/Family`);
      await write({ ...saved, moves: [], group: { ...saved.group, id: (await vfs.get(ADMIN_ACCESS, `${ALBUMS_ROOT}/Family`)).id } });
      await refused(reef.journal, 'Family');
      await write(saved);
      const record = `/var/lib/archive/filed/${saved.group.id}`;
      assertEquals([await vfs.exists(ADMIN_ACCESS, record), (await anna.exec(`cat ${record}`)).success, (await anna.exec(`echo '{}' > ${record}`)).success], [
        true,
        false,
        false,
      ]);

      // A place in staging taken again leaves the album as it is.
      const [again] = await stagePhotos(vfs, BATCH, 'reef', 1, owner);
      assertStringIncludes((await anna.exec(`staging undo ${reef.journal}`)).error ?? '', `${again} is there again`);
      assertEquals([await ownerOf(`${ALBUMS_ROOT}/Reef`), await ownerOf(`${files}/reef-0.jpg`)], [0, 0]);
      await asAnna.shouldSucceed(`rm ${again}`);
      assertEquals((await undo(reef.journal)).failed, []);
      assertEquals(await listing(vfs, BATCH), reef.before);

      // An id in an entry she writes herself leads to no file but a record.
      await cmd.shouldSucceed('echo "my secret" > /etc/closed.txt && chmod 600 /etc/closed.txt');
      const forgedId = '01HZXY7Z9ABCDEFG8JKMNPQRS9';
      const attrs = {
        inbox: 'anna',
        category: 'inbox',
        action: 'promote',
        files: 0,
        summary: 'forged',
        groups: [],
        at: new Date().toISOString(),
        state: 'done',
        created: ['../../../../etc/closed.txt'],
      };
      await asAnna.shouldSucceed(`echo '{"kind":"filed","moves":[],"groups":[]}' > ${STAGING}/journal/${forgedId}`);
      await asAnna.shouldSucceed(`attrs -J 'stagingJournal=${JSON.stringify(attrs)}' ${STAGING}/journal/${forgedId}`);
      assertEquals((await undo(forgedId)).failed, []);
      assertEquals(await vfs.exists(ADMIN_ACCESS, '/etc/closed.txt'), true);

      // The same group made an album by an administrator is not hers to undo.
      assertEquals(await vfs.exists(ADMIN_ACCESS, record), false);
      const theirsNow = await admin.execJson<StagingPromoteResult>(`staging promote ${GROUPS}/2019-07-03 --name Reef`);
      await refused(theirsNow.journal!, 'Reef');

      // Who the default owner is comes from the system, not from variables she sets.
      await cmd.shouldSucceed('user-exists cleo || user-create cleo --uid 3600');
      const cove = await promote('2019-07-04', 'Cove');
      await cmd.shouldSucceed(`chown -r cleo ${ALBUMS_ROOT}/Cove`);
      await asAnna.shouldSucceed(`mkdir -p /home/anna/fake && echo x > /home/anna/fake/admin && attrs -J 'uid=3600' /home/anna/fake/admin`);
      assertStringIncludes((await anna.exec(`USERS_PATH=/home/anna/fake staging undo ${cove.journal}`)).error ?? '', 'you may only look at');
      assertEquals(await ownerOf(`${ALBUMS_ROOT}/Cove`), 3600);
      await cmd.shouldSucceed('config set CFG_DEFAULT_ACCESS_MODE 0770');
    });

    await t.step('a photo she has hidden stays staged when its group is filed, and the album has no link to it', async () => {
      await cmd.shouldSucceed('config set CFG_DEFAULT_ACCESS_MODE 0750');
      const links = async (path: string) => (await listing(vfs, path)).filter((child) => child.softlink !== undefined).map((child) => child.softlink);
      /** A group `slug` of three photos, the first of them, its cover, hidden by her. */
      const hiding = async (slug: string, prefix: string) => {
        const photos = await stagePhotos(vfs, BATCH, prefix, 3, owner);
        await makeGroup(vfs, `${GROUPS}/${slug}`, prefix, photos, owner);
        await asAnna.shouldSucceed(`access-set ${photos[0]} --hide`);
        assertEquals((await vfs.children(ADMIN_ACCESS, `${GROUPS}/${slug}`)).filter((child) => isHiddenMode(child.node.props.mode)).length, 2);
        return photos;
      };
      const stillHidden = async (path: string) => {
        const { uid, mode } = (await vfs.get(ADMIN_ACCESS, path)).props;
        assertEquals([uid, isHiddenMode(mode)], [3400, true]);
      };

      const dune = await hiding('2019-08-01', 'dune');
      const before = await listing(vfs, BATCH);
      const made = await anna.execJson<StagingPromoteResult>('staging promote 2019-08-01 --name Dune');
      assertEquals([made.moved, made.failed], [2, []]);
      await stillHidden(dune[0]);
      assertEquals((await links(`${ALBUMS_ROOT}/Dune`)).filter((target) => target!.startsWith(STAGING)), []);
      assertEquals((await undo(made.journal!)).failed, []);
      assertEquals([await listing(vfs, BATCH), await vfs.exists(ADMIN_ACCESS, `${ALBUMS_ROOT}/Dune`)], [before, false]);
      // Back in staging the group has what she sees, and its key says nobody edited it.
      const group = await vfs.get<{ autoAlbum: AutoAlbumMeta }>(ADMIN_ACCESS, `${GROUPS}/2019-08-01`);
      const ids = await Promise.all(dune.slice(1).map(async (path) => (await vfs.get(ADMIN_ACCESS, path)).id));
      assertEquals(await readMembers(vfs, `${GROUPS}/2019-08-01`), dune.slice(1));
      assertEquals([group.attrs.autoAlbum.memberKey, group.attrs.autoAlbum.memberCount], [memberKeyOf(ids), 2]);

      const cover = await vfs.get(ADMIN_ACCESS, `${GROUPS}/2019-08-01/${COVER_LINK_NAME}`, { readlink: true });
      assertEquals(cover.props.softlink, dune[1]);

      // With nothing left that she sees, there is nothing to file.
      await asAnna.shouldSucceed(`access-set ${dune[1]} ${dune[2]} --hide`);
      await asAnna.shouldFailWith('staging promote 2019-08-01 --name Dune', 'no photos to file');
      assertEquals((await anna.execJson<StagingAcceptResult>('staging accept 2019-08-01 --confidence low')).skipped.length, 1);
      assertEquals([await vfs.exists(ADMIN_ACCESS, `${ALBUMS_ROOT}/Dune`), (await readMembers(vfs, `${GROUPS}/2019-08-01`)).length], [false, 2]);

      // Filed into an album that is there, the group goes with its links.
      const cape = await hiding('2019-08-02', 'cape');
      await asAnna.shouldSucceed(`album create ${ALBUMS_ROOT}/Cape --access private`);
      const filed = await anna.execJson<StagingPromoteResult>(`staging promote 2019-08-02 --into ${ALBUMS_ROOT}/Cape`);
      assertEquals([filed.moved, filed.failed, filed.groupsRemoved], [2, [], [`${GROUPS}/2019-08-02`]]);
      await stillHidden(cape[0]);
      assertEquals(await vfs.exists(ADMIN_ACCESS, `${GROUPS}/2019-08-02`), false);

      // While she shows hidden things, it is one of the group's photos, and is filed.
      await hiding('2019-08-03', 'bluff');
      const showing = await testCtx.server.createShellClient({ username: 'anna', password: 'secret1' });
      clients.push(showing);
      await testCommands(showing).shouldSucceed('hidden on --password=secret1');
      assertEquals((await showing.execJson<StagingPromoteResult>('staging promote 2019-08-03 --name Bluff')).moved, 3);
      assertEquals(isHiddenMode((await vfs.get(ADMIN_ACCESS, `${ALBUMS_ROOT}/Bluff/files/bluff-0.jpg`)).props.mode), true);
      await cmd.shouldSucceed('config set CFG_DEFAULT_ACCESS_MODE 0770');
    });

    await t.step('staging-link-repair takes out what an earlier version left in an album, and nothing made there since', async () => {
      const [left, linked, kept] = await stagePhotos(vfs, BATCH, 'left', 3, owner);
      const album = `${ALBUMS_ROOT}/Fen`;
      const link = (name: string, softlink: string) => vfs.create(ADMIN_ACCESS, 'softlink', album, name, { props: { ...owner, mode: 0o777, softlink } });
      await cmd.shouldSucceed(`mknode -t album ${album}`);
      await link('left-0.jpg', left);
      await link('visible.jpg', kept);
      await link('elsewhere.jpg', `${ALBUMS_ROOT}/Faces/files/face-0.jpg`);
      await asAnna.shouldSucceed(`access-set ${left} --hide`);
      await new Promise((done) => setTimeout(done, 5));
      await cmd.shouldSucceed(`mkdir ${album}/files`);
      await new Promise((done) => setTimeout(done, 5));
      await link('linked.jpg', linked);
      await asAnna.shouldSucceed(`access-set ${linked} --hide`);
      // An album without `files/` was no group.
      await cmd.shouldSucceed(`mknode -t album ${ALBUMS_ROOT}/Moss && ln -s ${kept} ${ALBUMS_ROOT}/Moss/kept.jpg`);

      const repair = (flags: string) => admin.execJson<StagingLinkRepairAnswer>(`staging-link-repair -v ${flags}`);
      const dry = await repair('');
      assertEquals([dry.removed, dry.applied, dry.paths], [1, false, [`${album}/left-0.jpg`]]);
      assertEquals(await vfs.exists(ADMIN_ACCESS, `${album}/left-0.jpg`, { follow: false }), true);
      assertEquals((await repair('--apply')).removed, 1);
      assertEquals((await listing(vfs, album)).map((child) => child.name), ['elsewhere.jpg', 'files', 'linked.jpg', 'visible.jpg']);
      assertEquals([await vfs.exists(ADMIN_ACCESS, left), (await repair('--apply')).removed], [true, 0]);
    });

    await t.step('photos she adds to a new album she may only look at are filed, and undone', async () => {
      await cmd.shouldSucceed('config set CFG_DEFAULT_ACCESS_MODE 0750');
      const usersGid = (await vfs.get<{ gid: number }>(ADMIN_ACCESS, '/etc/groups/users')).attrs.gid;
      const accessOf = async (path: string) => {
        const { uid, gid, mode } = (await vfs.get(ADMIN_ACCESS, path)).props;
        return [uid, gid, mode & 0o777];
      };
      const album = `${ALBUMS_ROOT}/Harbour`;
      const photos = await stagePhotos(vfs, BATCH, 'harbour', 2, owner);
      await asAnna.shouldSucceed(`access-set ${photos[0]} --pin`);
      const before = await listing(vfs, BATCH);
      const added = await anna.execJson<AlbumAddResult>(`album add ${album} ${photos.join(' ')} --create --name Harbour`);
      assertEquals([added.created, added.moved.length], [true, 2]);
      assertEquals(await accessOf(album), [0, usersGid, 0o750]);
      // The photos are shared as the album is, one that holds its own access too, and stay hers.
      for (const { to } of added.moved) assertEquals(await accessOf(to), [3400, usersGid, 0o750]);
      assertEquals((await anna.exec(`mkdir ${album}/x`)).success, false);
      assertEquals((await undo(added.journal!.join(' '))).failed, []);
      assertEquals([await listing(vfs, BATCH), await vfs.exists(ADMIN_ACCESS, album)], [before, false]);
      for (const photo of photos) assertEquals((await accessOf(photo))[0], 3400);

      // One that is refused leaves no album behind.
      const stuck = `${STAGING}/files/inbox/fast`;
      await asAnna.shouldSucceed(`mkdir -p ${stuck}`);
      const [held] = await stagePhotos(vfs, stuck, 'fast', 1, owner);
      await asAnna.shouldSucceed(`chmod 500 ${stuck}`);
      await asAnna.shouldFailWith(`album add ${album} ${held} --create --name Harbour`, 'nothing was filed');
      assertEquals([await vfs.exists(ADMIN_ACCESS, album), await vfs.exists(ADMIN_ACCESS, held)], [false, true]);
      await cmd.shouldSucceed('config set CFG_DEFAULT_ACCESS_MODE 0770');
    });

    await t.step('the step that made an album she may only look at is undone whole, while the album is as she made it', async () => {
      await cmd.shouldSucceed('config set CFG_DEFAULT_ACCESS_MODE 0750');
      const has = (path: string) => vfs.exists(ADMIN_ACCESS, path, { follow: false });
      const ownerOf = async (path: string) => (await vfs.get(ADMIN_ACCESS, path, { readlink: true })).props.uid;
      const undoAlbum = (path: string) => anna.execJson<AlbumUndoResult>(`album undo ${path}`);
      const album = `${ALBUMS_ROOT}/Regatta`;

      // Staged files of two categories, a staged folder and a photo of the library, linked.
      await asAnna.shouldSucceed('staging category phone --create');
      const other = `${STAGING}/files/phone`;
      await asAnna.shouldSucceed(`mkdir -p ${BATCH}/boats ${ALBUMS_ROOT}/Hers`);
      const [sail] = await stagePhotos(vfs, BATCH, 'sail', 1, owner);
      const [mast] = await stagePhotos(vfs, other, 'mast', 1, owner);
      await stagePhotos(vfs, `${BATCH}/boats`, 'boat', 2, owner);
      const [buoy, gull] = await stagePhotos(vfs, `${ALBUMS_ROOT}/Hers`, 'hers', 2, owner);
      const before = [await listing(vfs, BATCH), await listing(vfs, other)];
      const add = () => anna.execJson<AlbumAddResult>(`album add ${album} ${sail} ${mast} ${BATCH}/boats ${buoy} --create --name Regatta`);

      const added = await add();
      assertEquals([added.moved.length, added.added.length, added.journal!.length, await ownerOf(album)], [3, 1, 2, 0]);
      const undone = await undoAlbum(album);
      assertEquals(undone, { album, restored: 3, unlinked: 1, removed: true, failed: [] });
      assertEquals([await listing(vfs, BATCH), await listing(vfs, other)], before);
      assertEquals([await has(album), await has(buoy), await ownerOf(sail), await ownerOf(`${BATCH}/boats`)], [false, true, 3400, 3400]);

      // Each entry undone alone leaves the rest in the album, which is the default owner's again.
      const again = await add();
      assertEquals((await undo(again.journal![0])).failed, []);
      assertEquals([await ownerOf(album), (await anna.exec(`mkdir ${album}/x`)).success], [0, false]);
      assertEquals(await undoAlbum(album), { album, restored: 1, unlinked: 1, removed: true, failed: [] });
      assertEquals([await listing(vfs, BATCH), await listing(vfs, other), await has(album)], [...before, false]);

      // Moved pictures go back, whosever they are, and stay theirs.
      await cmd.shouldSucceed(`mkdir ${ALBUMS_ROOT}/Open && chmod 0777 ${ALBUMS_ROOT}/Open`);
      const [shared] = await stagePhotos(vfs, `${ALBUMS_ROOT}/Open`, 'shared', 1, { uid: 0, gid: owner.gid });
      await cmd.shouldSucceed(`chmod 0666 ${shared}`);
      const move = () => anna.execJson<AlbumMoveResult>(`album move ${album} ${buoy} ${gull} ${shared} --create --name Regatta`);
      assertEquals((await move()).moved.length, 3);
      assertEquals([await ownerOf(album), (await anna.exec(`mv ${album}/hers-0.jpg ${ALBUMS_ROOT}/Hers`)).success], [0, false]);

      // Not once anything is changed in it, nor by anyone else, nor into a place taken again.
      const refused = async (message: string) => {
        assertStringIncludes((await anna.exec(`album undo ${album}`)).error ?? '', message);
        assertEquals([await ownerOf(album), await ownerOf(`${album}/shared-0.jpg`), await has(buoy)], [0, 0, message.includes('there again')]);
      };
      assertStringIncludes((await admin.exec(`album undo ${album}`)).error ?? '', 'is not known to be made by you');
      const changes: [string, string][] = [
        [`echo x > ${album}/theirs.txt`, `rm ${album}/theirs.txt`],
        [`mv ${album}/hers-1.jpg ${album}/better.jpg`, `mv ${album}/better.jpg ${album}/hers-1.jpg`],
        [`chown admin ${album}/hers-1.jpg`, `chown anna ${album}/hers-1.jpg`],
        [`chmod 0600 ${album}/shared-0.jpg`, `chmod 0666 ${album}/shared-0.jpg`],
      ];
      for (const [change, back] of changes) {
        await cmd.shouldSucceed(change);
        await refused('you may only look at');
        await cmd.shouldSucceed(back);
      }
      await asAnna.shouldSucceed(`echo x > ${buoy}`);
      await refused(`${buoy} is there again`);
      await asAnna.shouldSucceed(`rm ${buoy}`);
      assertEquals(await undoAlbum(album), { album, restored: 3, unlinked: 0, removed: true, failed: [] });
      assertEquals([await has(album), await ownerOf(buoy), await ownerOf(gull), await ownerOf(shared)], [false, 3400, 3400, 0]);

      // A folder of someone else's is not hers for having the name of an album's own, whatever entry she writes.
      await cmd.shouldSucceed(`mkdir ${ALBUMS_ROOT}/Open/relations && chown bella ${ALBUMS_ROOT}/Open/relations && chmod 0777 ${ALBUMS_ROOT}/Open/relations`);
      await anna.execJson<AlbumMoveResult>(`album move ${album} ${ALBUMS_ROOT}/Open/relations --create --name Regatta`);
      const forge = async (entry: string, plan: unknown) => {
        const created = [(await vfs.get(ADMIN_ACCESS, album)).id];
        const attrs = {
          inbox: 'anna',
          category: 'inbox',
          action: 'file',
          files: 0,
          summary: 'forged',
          groups: [],
          at: new Date().toISOString(),
          state: 'done',
          created,
          albums: created,
        };
        await asAnna.shouldSucceed(`echo '${JSON.stringify(plan)}' > ${STAGING}/journal/${entry}`);
        await asAnna.shouldSucceed(`attrs -J 'stagingJournal=${JSON.stringify(attrs)}' ${STAGING}/journal/${entry}`);
        return (await anna.exec(`staging undo ${entry}`)).success;
      };
      assertEquals(await forge('01HZXY7Z9ABCDEFG8JKMNPQRT0', { kind: 'filed', moves: [], groups: [] }), true);
      assertEquals([await ownerOf(album), await ownerOf(`${album}/relations`)], [0, 3700]);
      // Nor does an undo that fails leave her the album.
      assertEquals(await forge('01HZXY7Z9ABCDEFG8JKMNPQRT1', { kind: 'filed', moves: [], groups: [{ path: '/home/anna/x' }] }), false);
      assertEquals(await ownerOf(album), 0);
      assertEquals((await undoAlbum(album)).removed, true);
      assertEquals(await ownerOf(`${ALBUMS_ROOT}/Open/relations`), 3700);

      // Nor is a picture moved there hers for an entry that says it was staged.
      await move();
      const { props, id } = await vfs.get(ADMIN_ACCESS, `${album}/shared-0.jpg`);
      const plan = { kind: 'filed', moves: [{ id, from: `${BATCH}/shared-0.jpg`, to: `${album}/shared-0.jpg`, mode: 0o600, gid: owner.gid }], groups: [] };
      await forge('01HZXY7Z9ABCDEFG8JKMNPQRT2', plan);
      const [at] = (await vfs.resolveIdPaths(ADMIN_ACCESS, [id])).get(id)!;
      assertEquals([await ownerOf(at), props.uid], [0, 0]);
      if (at !== shared) await cmd.shouldSucceed(`mv ${at} ${shared} && chmod 0666 ${shared}`);
      assertEquals((await undoAlbum(album)).removed, true);

      // A staged file with the name of an album's own is content: it is never deleted with the album.
      const [profile] = (await stagePhotos(vfs, BATCH, 'profile', 1, owner)).map((path) => path.replace('profile-0.jpg', '.profile'));
      await asAnna.shouldSucceed(`mv ${BATCH}/profile-0.jpg ${profile}`);
      const addProfile = () => anna.execJson<AlbumAddResult>(`album add ${album} ${profile} --create --name Regatta`);
      await addProfile();
      assertEquals((await undoAlbum(album)).removed, true);
      await cmd.shouldSucceed('config set CFG_DEFAULT_ACCESS_MODE 0770');
      await addProfile();
      await asAnna.shouldSucceed(`echo x > ${profile}`);
      await anna.exec(`album undo ${album}`);
      assertEquals(await has(`${album}/.profile`), true);
      await asAnna.shouldSucceed(`mv ${album}/.profile ${profile}`);
      await cmd.shouldSucceed(`rm -r ${album} ${profile} && config set CFG_DEFAULT_ACCESS_MODE 0750`);

      // The links to its labels in an album something is left in stay whose they were.
      const labelled = await add();
      await cmd.shouldSucceed(`mkdir ${album}/relations && chown bella ${album}/relations && chmod 0777 ${album}/relations`);
      assertEquals((await undo(labelled.journal![0])).failed, []);
      assertEquals([await ownerOf(album), await ownerOf(`${album}/relations`)], [0, 3700]);
      assertEquals((await undoAlbum(album)).removed, true);
      assertEquals([await listing(vfs, BATCH), await listing(vfs, other)], before);

      // In one she may change, what others put there since stays, and the album with it.
      await cmd.shouldSucceed('config set CFG_DEFAULT_ACCESS_MODE 0770');
      await move();
      await cmd.shouldSucceed(`echo x > ${album}/theirs.txt`);
      assertEquals(await undoAlbum(album), { album, restored: 3, unlinked: 0, removed: false, failed: [] });
      assertEquals([await ownerOf(album), await has(`${album}/theirs.txt`), await has(buoy)], [0, true, true]);
    });

    await t.step('a record that cannot be written fails nothing, one is written whatever becomes of the sweep, and the log says why', async () => {
      const made = await vfs.create(ADMIN_ACCESS, 'album', ALBUMS_ROOT, 'Logged');
      const recordWith = async (broken: string) => {
        // Only what is asked of it from outside fails: its own methods run on the real one.
        const failing = new Proxy(vfs, {
          get: (real, name) => {
            if (name === broken) return () => Promise.reject(new Error('the store is away'));
            const value = Reflect.get(real, name, real);
            return typeof value === 'function' ? value.bind(real) : value;
          },
        });
        const logged: string[] = [];
        const { error } = console;
        console.error = (...said: unknown[]) => void logged.push(said.join(' '));
        try {
          await recordFiled({ sys: { vfs: failing }, access: ADMIN_ACCESS } as unknown as Command, made.id, [], { placed: [], journal: [] });
        } finally {
          console.error = error;
        }
        return [logged.filter((line) => line.startsWith('staging: ') && line.includes('the store is away')).length, (await recordOf(vfs, made.id)) !== undefined];
      };
      assertEquals(await recordWith('getNodesByIds'), [1, false]);
      assertEquals(await recordWith('children'), [1, true]);
    });

    await t.step('what is in a staged folder has its own sharing again once its filing is undone', async () => {
      const usersGid = (await vfs.get<{ gid: number }>(ADMIN_ACCESS, '/etc/groups/users')).attrs.gid;
      const accessOf = async (path: string) => {
        const { uid, gid, mode, acl } = (await vfs.get(ADMIN_ACCESS, path, { readlink: true })).props;
        return [uid, gid, mode & 0o7777, acl ?? []];
      };
      const seeing = await testCtx.server.createShellClient({ username: 'anna', password: 'secret1' });
      clients.push(seeing);
      const dir = `${BATCH}/dunes`;
      const album = `${ALBUMS_ROOT}/Dunes`;
      await asAnna.shouldSucceed(`mkdir -p ${dir}/deep`);
      const [open, pinned] = await stagePhotos(vfs, dir, 'dune', 2, owner);
      const [deep] = await stagePhotos(vfs, `${dir}/deep`, 'deep', 1, owner);
      const [single] = await stagePhotos(vfs, BATCH, 'single', 1, owner);
      for (const photo of [deep, single]) {
        await vfs.createTree(ADMIN_ACCESS, photo, [{ type: 'directory', name: 'thumbnails', props: { ...owner, mode: 0o750 } }]);
      }
      await asAnna.shouldSucceed(
        `chmod 0700 ${deep} && chmod 0750 ${single} && access-set ${open} -m g:users:r && access-set ${pinned} --mode=0604 --pin && ln -s ${single} ${dir}/link.jpg`,
      );
      const paths = [dir, `${dir}/deep`, open, pinned, deep, `${dir}/link.jpg`, single];
      const all = () => Promise.all(paths.map(accessOf));
      const before = await all();

      const add = async () => {
        const added = await anna.execJson<AlbumAddResult>(`album add ${album} ${dir} ${single} --create --name Dunes`);
        assertEquals((await accessOf(`${album}/dunes/deep/deep-0.jpg`))[1], usersGid);
        assertEquals((await accessOf(`${album}/dunes/deep/deep-0.jpg/thumbnails`))[1], usersGid);
        return added.journal![0];
      };
      const entry = await add();
      // Made there since: with the folder's sharing in the album, or its own.
      await asAnna.shouldSucceed(`echo x > ${album}/dunes/since.txt && access-set ${album}/dunes/since.txt --reference ${album}/dunes`);
      await asAnna.shouldSucceed(`echo x > ${album}/dunes/own.txt && chmod 0604 ${album}/dunes/own.txt`);
      const own = await accessOf(`${album}/dunes/own.txt`);
      assertEquals((await undo(entry)).failed, []);
      assertEquals(await all(), before);
      assertEquals([(await accessOf(`${dir}/since.txt`))[1], await accessOf(`${dir}/own.txt`)], [owner.gid, own]);
      // What is under a photo is shared as the photo is.
      for (const [photo, bits] of [[deep, 0], [single, 0o050]] as const) assertEquals(await accessOf(`${photo}/thumbnails`), [3400, owner.gid, 0o700 | bits, []]);

      // An entry of archive up to 0.22.22 does not say what was in the folder: it is shared as the folder was, at most.
      const older = await add();
      const { inside, ...plan } = await anna.execJson<Record<string, unknown>>(`cat ${STAGING}/journal/${older}`);
      assertEquals(Array.isArray(inside), true);
      await asAnna.shouldSucceed(`echo '${JSON.stringify(plan)}' > ${STAGING}/journal/${older}`);
      assertEquals((await undo(older)).failed, []);
      assertEquals([(await accessOf(deep))[1], (await accessOf(open))[1], await accessOf(pinned)], [owner.gid, owner.gid, before[3]]);

      // A folder linked into itself, a photo the album has as well, and one of a group that is not hers.
      const [kept, foreign] = await stagePhotos(vfs, dir, 'odd', 2, owner);
      await asAnna.shouldSucceed(`ln ${dir} ${dir}/deep/loop && access-set ${deep} -m g:users:r`);
      await cmd.shouldSucceed('group-exists rowers || group-create rowers --gid 1500');
      await vfs.update(ADMIN_ACCESS, foreign, { props: { gid: 1500 } });
      const odd = await add();
      await vfs.unlink(ADMIN_ACCESS, `${album}/dunes/deep/loop`, `${album}/dunes/deep`);
      await asAnna.shouldSucceed(`ln ${album}/dunes/odd-0.jpg ${album}/kept.jpg`);
      const shared = await accessOf(`${album}/kept.jpg`);
      assertEquals((await undo(odd)).failed, []);
      assertEquals([await accessOf(kept), await accessOf(foreign)], [shared, [3400, usersGid, 0o600, []]]);
      // What is under a photo has its access list too.
      assertEquals((await accessOf(`${deep}/thumbnails`))[3], (await accessOf(deep))[3]);
      await asAnna.shouldSucceed(`rm ${album}/kept.jpg`);

      // Someone else's photo in the folder is not hers to share by what she writes in the entry.
      const [his] = await stagePhotos(vfs, dir, 'his', 1, { uid: 3500, gid: 3500 });
      const forged = (await anna.execJson<AlbumAddResult>(`album add ${ALBUMS_ROOT}/Forged ${dir} --create`)).journal![0];
      const true_ = await anna.execJson<Record<string, unknown>>(`cat ${STAGING}/journal/${forged}`);
      const hisId = (await vfs.get(ADMIN_ACCESS, `${ALBUMS_ROOT}/Forged/dunes/his-0.jpg`)).id;
      const lie = { ...true_, inside: [{ ids: [hisId], mode: 0o600, gid: 3500, acl: [{ uid: 3400, mode: 7 }] }] };
      await asAnna.shouldSucceed(`echo '${JSON.stringify(lie)}' > ${STAGING}/journal/${forged}`);
      await admin.execJson<StagingUndoResult>(`staging undo ${forged} --user anna`);
      assertEquals([(await accessOf(his))[0], (await accessOf(his))[3]], [3500, []]);
      await cmd.shouldSucceed(`rm ${his}`);

      // Nor when the whole folder is someone else's.
      await cmd.shouldSucceed(`mkdir ${BATCH}/his`);
      const [bobs] = await stagePhotos(vfs, `${BATCH}/his`, 'bobs', 1, { uid: 3500, gid: 3500 });
      await cmd.shouldSucceed(`chmod 0600 ${bobs}`);
      await vfs.update(ADMIN_ACCESS, `${BATCH}/his`, { props: { uid: 3500, gid: 3500, mode: 0o700 } });
      const theirs = (await admin.execJson<AlbumAddResult>(`album add ${ALBUMS_ROOT}/His ${BATCH}/his --create`)).journal![0];
      const { inside: _, ...rest } = await admin.execJson<Record<string, unknown>>(`cat ${STAGING}/journal/${theirs}`);
      const claim = {
        ...rest,
        inside: [{ ids: [(await vfs.get(ADMIN_ACCESS, `${ALBUMS_ROOT}/His/his/bobs-0.jpg`)).id], mode: 0o600, gid: 3500, acl: [{ uid: 3400, mode: 7 }] }],
      };
      await asAnna.shouldSucceed(`echo '${JSON.stringify(claim)}' > ${STAGING}/journal/${theirs}`);
      const inAlbum = await accessOf(`${ALBUMS_ROOT}/His/his/bobs-0.jpg`);
      await admin.execJson<StagingUndoResult>(`staging undo ${theirs} --user anna`);
      assertEquals(await accessOf(bobs), inAlbum);
      await cmd.shouldSucceed(`rm -r ${BATCH}/his`);

      // What was made under a photo its owner cannot enter, and what a link in a filed folder leads to.
      const [plain] = await stagePhotos(vfs, dir, 'plain', 1, owner);
      await asAnna.shouldSucceed(`mkdir /home/anna/priv && chmod 0700 /home/anna/priv && ln -s /home/anna/priv ${dir}/lnk`);
      const last = (await anna.execJson<AlbumAddResult>(`album add ${ALBUMS_ROOT}/Last ${dir} --create`)).journal![0];
      const faces = `${ALBUMS_ROOT}/Last/dunes/plain-0.jpg`;
      await asAnna.shouldSucceed(`mkdir -p ${faces}/thumbnails/one && access-set ${faces} --reference ${ALBUMS_ROOT}/Last/dunes`);
      assertEquals((await undo(last)).failed, []);
      for (const path of ['', '/thumbnails', '/thumbnails/one']) assertEquals((await accessOf(`${plain}${path}`))[1], owner.gid);
      assertEquals((await accessOf(plain))[2], 0o640);
      assertEquals(((await accessOf('/home/anna/priv'))[2] as number) & 0o007, 0);

      // A photo hidden before stays hidden when the folder comes out of a hidden album.
      await testCommands(seeing).shouldSucceed('hidden on --password=secret1');
      await asAnna.shouldSucceed('echo x > /home/anna/pics.jpg');
      await testCommands(seeing).shouldSucceed(
        `access-set ${deep} --hide && chmod 0600 /home/anna/pics.jpg && access-set /home/anna/pics.jpg --hide && ln -s /home/anna/pics.jpg ${dir}/pics.jpg && mknode -t album ${ALBUMS_ROOT}/Secret && access-set ${ALBUMS_ROOT}/Secret --hide`,
      );
      const secret = await seeing.execJson<AlbumAddResult>(`album add ${ALBUMS_ROOT}/Secret ${dir}`);
      // What a link leads to is shown since, and stays so.
      await testCommands(seeing).shouldSucceed('access-set /home/anna/pics.jpg --unhide');
      assertEquals((await seeing.execJson<StagingUndoResult>(`staging undo ${secret.journal![0]}`)).failed, []);
      const hidden = async (path: string) => isHiddenMode((await vfs.get(ADMIN_ACCESS, path)).props.mode);
      assertEquals([await hidden(dir), await hidden(open), await hidden('/home/anna/pics.jpg'), await hidden(deep), await hidden(`${deep}/thumbnails`)], [
        false,
        false,
        false,
        true,
        true,
      ]);
    });

    await t.step('an undo cut off before the sharing was written gives it back when run again', async () => {
      const accessOf = async (path: string) => {
        const { uid, gid, mode, acl } = (await vfs.get(ADMIN_ACCESS, path, { readlink: true })).props;
        return [uid, gid, mode & 0o7777, acl ?? []];
      };
      const dir = `${BATCH}/reef`;
      await asAnna.shouldSucceed(`mkdir -p ${dir}/deep`);
      const [photo, listed, chosen] = await stagePhotos(vfs, BATCH, 'reef', 3, owner);
      const [inside] = await stagePhotos(vfs, `${dir}/deep`, 'coral', 1, owner);
      await vfs.createTree(ADMIN_ACCESS, photo, [{ type: 'directory', name: 'thumbnails', props: { ...owner, mode: 0o750 } }]);
      await asAnna.shouldSucceed(`chmod 0750 ${photo} && access-set ${listed} -m g:users:r && chmod 0700 ${dir} && chmod 0640 ${inside}`);
      const paths = [photo, `${photo}/thumbnails`, listed, dir, `${dir}/deep`, inside];
      const all = () => Promise.all(paths.map(accessOf));
      const before = await all();

      for (const by of ['her', 'an administrator'] as const) {
        const album = `${ALBUMS_ROOT}/Reef-${by.length}`;
        await asAnna.shouldSucceed(`mknode -t album ${album} && access-set ${album} --mode=0755 -m g:users:rx`);
        const entry = (await anna.execJson<AlbumAddResult>(`album add ${album} ${photo} ${listed} ${chosen} ${dir}`)).journal![0];
        assertEquals((await accessOf(`${album}/reef-0.jpg`))[3], (await accessOf(album))[3]);
        // The files moved back, and the undo ended there; the album has another name since.
        await asAnna.shouldSucceed(`mv ${album}/reef-0.jpg ${photo} && mv ${album}/reef-1.jpg ${listed} && mv ${album}/reef-2.jpg ${chosen} && mv ${album}/reef ${dir}`);
        await asAnna.shouldSucceed(`mv ${album} ${album}-since`);
        // What she shared otherwise herself is as she left it.
        await asAnna.shouldSucceed(`access-set ${chosen} -b --mode=0604`);
        const kept = await accessOf(chosen);
        const answer = by === 'her' ? await undo(entry) : await admin.execJson<StagingUndoResult>(`staging undo ${entry} --user anna`);
        assertEquals([answer.failed, answer.restoredFiles], [[], 3]);
        assertEquals(await all(), before);
        assertEquals(await accessOf(chosen), kept);
      }

      // Out of a private album, whose sharing is much like what she may choose herself since.
      const seeing = await testCtx.server.createShellClient({ username: 'anna', password: 'secret1' });
      clients.push(seeing);
      await testCommands(seeing).shouldSucceed('hidden on --password=secret1');
      const album = `${ALBUMS_ROOT}/Grotto`;
      await asAnna.shouldSucceed(`mknode -t album ${album} && access-set ${album} --mode=0700 && access-set ${chosen} --mode=0640`);
      const [closed] = await stagePhotos(vfs, dir, 'closed', 1, owner);
      const [private_, pinned] = await stagePhotos(vfs, BATCH, 'private', 2, owner);
      const [bobs] = await stagePhotos(vfs, BATCH, 'bobs', 1, { uid: 3500, gid: owner.gid });
      await asAnna.shouldSucceed(`chmod 0644 ${closed} && chmod 0644 ${private_} && chmod 0644 ${pinned}`);
      await vfs.update(ADMIN_ACCESS, bobs, { props: { mode: 0o666 } });
      const entry = (await anna.execJson<AlbumAddResult>(`album add ${album} ${photo} ${listed} ${chosen} ${private_} ${pinned} ${bobs} ${dir}`)).journal![0];
      for (const [i, path] of [photo, listed, chosen].entries()) await asAnna.shouldSucceed(`mv ${album}/reef-${i}.jpg ${path}`);
      await asAnna.shouldSucceed(`mv ${album}/reef ${dir} && mv ${album}/private-0.jpg ${private_} && mv ${album}/private-1.jpg ${pinned} && mv ${album}/bobs-0.jpg ${bobs}`);
      await vfs.update(ADMIN_ACCESS, bobs, { props: { mode: 0o700, gid: (await vfs.get(ADMIN_ACCESS, album)).props.gid } });
      await testCommands(seeing).shouldSucceed(
        `access-set ${chosen} --hide && chmod 0600 ${closed} && chmod 0600 ${private_} && access-set ${pinned} --mode=0700 -b --drop-links --pin`,
      );
      assertEquals((await seeing.execJson<StagingUndoResult>(`staging undo ${entry}`)).failed, []);
      // What is under a photo is never opened further than it was in the album.
      const besides = (rows: unknown[]) => rows.filter((_, i) => paths[i] !== `${photo}/thumbnails`);
      assertEquals(besides(await all()), besides(before));
      assertEquals(isHiddenMode((await vfs.get(ADMIN_ACCESS, chosen)).props.mode), true);
      assertEquals([(await accessOf(closed))[2], (await accessOf(private_))[2], (await accessOf(pinned))[2], (await accessOf(bobs))[2]], [0o600, 0o600, 0o700, 0o700]);
      await cmd.shouldSucceed(`rm ${bobs}`);

      // The same in a folder when she is the default owner herself.
      await cmd.shouldSucceed('config set CFG_DEFAULT_ACCESS_OWNER anna');
      await asAnna.shouldSucceed(`chmod 0644 ${closed}`);
      const own = (await anna.execJson<AlbumAddResult>(`album add ${album} ${dir}`)).journal![0];
      await asAnna.shouldSucceed(`mv ${album}/reef ${dir} && chmod 0600 ${closed}`);
      assertEquals((await undo(own)).failed, []);
      assertEquals([(await accessOf(closed))[2], (await accessOf(inside))[2], (await accessOf(dir))[2]], [0o600, 0o640, 0o700]);
      await cmd.shouldSucceed('config set CFG_DEFAULT_ACCESS_OWNER admin');
    });

    await t.step('photos of a person she may look at but not change are filed, and stay linked to them', async () => {
      const [face, plain] = await stagePhotos(vfs, BATCH, 'face', 2, owner);
      await cmd.shouldSucceed('mkdir -p /archive/people && mknode -t person /archive/people/Bo');
      await cmd.shouldSucceed(`relate /archive/people/Bo ${face} depicted-in --reverse depicts && access-set /archive/people/Bo --mode 0750 --group users`);
      await makeGroup(vfs, `${GROUPS}/2019-06-21`, 'Faces', [face, plain], owner);
      const result = await anna.execJson<StagingPromoteResult>('staging promote 2019-06-21 --name Faces');
      assertEquals([result.moved, result.failed], [2, []]);
      const link = await vfs.get(ADMIN_ACCESS, '/archive/people/Bo/relations/depicted-in-face-0.jpg', { follow: false });
      assertEquals([link.props.softlink, link.props.uid], [`${ALBUMS_ROOT}/Faces/files/face-0.jpg`, 0]);
    });

    await t.step('a journal entry she writes herself is undone with no more than her own authority', async () => {
      const at = new Date().toISOString();
      /** Write entry `id`, a filing whose group was `target`, and undo it: what refused it, if anything did. */
      const forge = async (id: string, target: string, from: string, props: Record<string, unknown>): Promise<string | undefined> => {
        const node = await vfs.get(ADMIN_ACCESS, target);
        const plan = { kind: 'filed', moves: [], groups: [], group: { id: node.id, from, to: target, links: [], props, attrs: { routingKey: 'system.vfs.#' } } };
        const entry = { inbox: 'anna', category: 'inbox', action: 'promote', files: 0, summary: 'forged', groups: [], at, state: 'done' };
        await asAnna.shouldSucceed(`echo '${JSON.stringify(plan)}' > ${STAGING}/journal/${id}`);
        await asAnna.shouldSucceed(`attrs -J 'stagingJournal=${JSON.stringify(entry)}' ${STAGING}/journal/${id}`);
        return (await anna.exec(`staging undo ${id}`)).error;
      };
      /** Node `id`, wherever the undo left it. */
      const node = async (id: string) => vfs.get<{ routingKey?: string }>(ADMIN_ACCESS, (await vfs.resolveIdPaths(ADMIN_ACCESS, [id])).get(id)![0]);

      // Her own node, which the plan would give to the administrator with an administrator's attr.
      await asAnna.shouldSucceed('mkdir /home/anna/album1');
      const own = await vfs.get(ADMIN_ACCESS, '/home/anna/album1');
      const forged = await forge('01HZXY7Z9ABCDEFG8JKMNPQRS0', '/home/anna/album1', '/home/anna/pwned', { uid: 0, gid: 0, mode: 0o755 });
      assertStringIncludes(forged ?? '', 'Access denied');
      assertEquals([(await node(own.id)).props.uid, (await node(own.id)).attrs.routingKey], [3400, undefined]);

      // An album the default owner holds stays theirs: the server has no record of her making it from a group.
      await asAnna.shouldSucceed(`album create ${ALBUMS_ROOT}/Picnic`);
      await stagePhotos(vfs, `${ALBUMS_ROOT}/Picnic`, 'picnic', 1, { uid: 0, gid: home.props.gid });
      const picnic = await vfs.get(ADMIN_ACCESS, `${ALBUMS_ROOT}/Picnic`);
      assertEquals(picnic.props.uid, 0);
      await forge('01HZXY7Z9ABCDEFG8JKMNPQRS1', `${ALBUMS_ROOT}/Picnic`, `${GROUPS}/picnic`, { uid: 3400, gid: home.props.gid, mode: 0o700 });
      const kept = await vfs.get<{ routingKey?: string }>(ADMIN_ACCESS, `${ALBUMS_ROOT}/Picnic`);
      assertEquals([kept.id, kept.props.uid, kept.attrs.routingKey], [picnic.id, 0, undefined]);

      // Another member's album she may write is not hers to take.
      await cmd.shouldSucceed('user-create bo --uid 3500');
      await cmd.shouldSucceed(`mkdir ${ALBUMS_ROOT}/Bo && chown bo ${ALBUMS_ROOT}/Bo && chmod 0777 ${ALBUMS_ROOT}/Bo`);
      const bo = await vfs.get(ADMIN_ACCESS, `${ALBUMS_ROOT}/Bo`);
      const taken = await forge('01HZXY7Z9ABCDEFG8JKMNPQRS2', `${ALBUMS_ROOT}/Bo`, `${GROUPS}/bo`, { uid: 3400, gid: home.props.gid, mode: 0o700 });
      assertStringIncludes(taken ?? '', `${ALBUMS_ROOT}/Bo is not the library's default owner's, to take back`);
      assertEquals([(await node(bo.id)).props.uid, await vfs.exists(ADMIN_ACCESS, `${ALBUMS_ROOT}/Bo`)], [3500, true]);
    });

    await t.step('only a photo the server knows was hers comes back hers, whatever the entry says', async () => {
      const RECORDS = '/var/lib/archive/filed';
      const ownerOf = async (path: string) => (await vfs.get(ADMIN_ACCESS, path)).props.uid;
      const entryId = async (name: string) => (await vfs.get(ADMIN_ACCESS, `${STAGING}/journal/${name}`)).id;
      const open = `${ALBUMS_ROOT}/Commons`;
      await cmd.shouldSucceed(`mknode -t album ${open} && chmod 0777 ${open}`);
      /** A picture of the default owner's that anyone may write. */
      const openPicture = async (name: string, dir = open) => {
        const [path] = await stagePhotos(vfs, dir, name, 1, { uid: 0, gid: 0 });
        await cmd.shouldSucceed(`chmod 0666 ${path}`);
        return path;
      };

      // An entry she writes herself, alone, naming albums she did make, and in place of a true one.
      const [mine] = await stagePhotos(vfs, BATCH, 'mine', 1, owner);
      const added = await anna.execJson<AlbumAddResult>(`album add ${open} ${mine}`);
      const [real] = added.journal!;
      const made = await anna.execJson<AlbumAddResult>(`album add ${ALBUMS_ROOT}/Mine ${(await stagePhotos(vfs, BATCH, 'made', 1, owner))[0]} --create`);
      const madeId = (await vfs.get(ADMIN_ACCESS, `${ALBUMS_ROOT}/Mine`)).id;
      const forgeries = [['01HZXY7Z9ABCDEFG8JKMNPQRV0', []], [real, []], ['01HZXY7Z9ABCDEFG8JKMNPQRV1', [madeId, await entryId(made.journal![0])]]] as const;
      for (const [entry, created] of forgeries) {
        const target = await openPicture(`open-${entry.slice(-2).toLowerCase()}`);
        const { id } = await vfs.get(ADMIN_ACCESS, target);
        const from = `${BATCH}/${target.split('/').at(-1)}`;
        const true_ = entry === real ? (await anna.execJson<{ moves: unknown[] }>(`cat ${STAGING}/journal/${real}`)).moves : [];
        const plan = { kind: 'filed', moves: [...true_, { id, from, to: target, mode: 0o600, gid: owner.gid }], groups: [] };
        const attrs = { inbox: 'anna', category: 'inbox', action: 'file', files: 1, summary: 'forged', groups: [], at: new Date().toISOString(), state: 'done', created };
        await asAnna.shouldSucceed(`echo '${JSON.stringify(plan)}' > ${STAGING}/journal/${entry}`);
        await asAnna.shouldSucceed(`attrs -J 'stagingJournal=${JSON.stringify(attrs)}' ${STAGING}/journal/${entry}`);
        if (entry === real) await cmd.shouldSucceed(`chown admin ${open}/mine-0.jpg && chmod 0666 ${open}/mine-0.jpg`);
        const record = `${RECORDS}/${await entryId(entry)}`;
        assertEquals([await vfs.exists(ADMIN_ACCESS, record), (await anna.exec(`echo '{}' > ${record}`)).success], [entry === real, false]);
        assertEquals((await undo(entry)).failed.flatMap((each) => each.files), entry === real || created.length > 0 ? [] : [from]);
        assertEquals(await ownerOf(from), 0);
        // The record goes with the entry it was for.
        assertEquals(await vfs.exists(ADMIN_ACCESS, record), false);
      }
      // The one of hers beside it, given to the default owner since, is hers again.
      assertEquals([await ownerOf(mine), (await vfs.get(ADMIN_ACCESS, mine)).props.mode & 0o777], [3400, 0o640]);
      assertEquals((await undo(made.journal!.join(' '))).failed, []);

      // One she takes into staging and files is not hers either, into an album that is there or a new one.
      for (const slug of ['2019-09-01', '2019-09-02']) {
        const target = await openPicture(`lure-${slug}`);
        const staged = `${BATCH}/${target.split('/').at(-1)}`;
        await asAnna.shouldSucceed(`mv ${target} ${staged}`);
        const [own] = await stagePhotos(vfs, BATCH, `own-${slug}`, 1, owner);
        await makeGroup(vfs, `${GROUPS}/${slug}`, 'Lure', [staged, own], owner);
        const result = await anna.execJson<StagingPromoteResult>(`staging promote ${slug} ${slug === '2019-09-01' ? `--into ${open}` : '--name Lure'}`);
        assertEquals([result.moved, result.failed], [2, []]);
        assertEquals((await undo(result.journal!)).failed, []);
        assertEquals([await ownerOf(staged), await ownerOf(own)], [0, 3400]);
      }

      // Nor is one put under a photo of hers, moved or linked there, while what was under it comes back hers.
      const [host] = await stagePhotos(vfs, BATCH, 'host', 1, owner);
      await vfs.createTree(ADMIN_ACCESS, host, [{
        type: 'directory',
        name: 'thumbnails',
        props: { ...owner, mode: 0o750 },
        children: [{ type: 'file', name: 'grid', props: { ...owner, mode: 0o640 } }],
      }]);
      await cmd.shouldSucceed(`chmod 0770 ${host}`);
      await makeGroup(vfs, `${GROUPS}/2019-09-04`, 'Host', [host], owner);
      const [under, linked] = [await openPicture('under'), await openPicture('linked')];
      const hosted = await anna.execJson<StagingPromoteResult>('staging promote 2019-09-04 --name Host');
      await cmd.shouldSucceed(`chmod 0777 ${ALBUMS_ROOT}/Host/files/host-0.jpg`);
      await asAnna.shouldSucceed(`mv ${under} ${ALBUMS_ROOT}/Host/files/host-0.jpg/under-0.jpg && ln ${linked} ${ALBUMS_ROOT}/Host/files/host-0.jpg/linked.jpg`);
      // A face found in it since is the default owner's, and comes back with it.
      await cmd.shouldSucceed(`mkdir -p ${ALBUMS_ROOT}/Host/files/host-0.jpg/faces/one && chown -r admin ${ALBUMS_ROOT}/Host/files/host-0.jpg/faces`);
      // So is a rendition given its name once it is finished, but not a picture made since and moved there, or given a name there in place of its own,
      // nor what is in a folder moved there.
      const inHost = `${ALBUMS_ROOT}/Host/files/host-0.jpg`;
      await cmd.shouldSucceed(`echo x > ${inHost}/faces/one/.part && mv ${inHost}/faces/one/.part ${inHost}/faces/one/crop`);
      const [since, relinked] = [await openPicture('since'), await openPicture('relinked')];
      await cmd.shouldSucceed(`mkdir -p ${open}/box && echo x > ${open}/box/inside && chmod 0777 ${open}/box && chmod 0666 ${open}/box/inside`);
      // The default owner's in a folder of hers that she moves there, or takes out and puts back, is made elsewhere too.
      await asAnna.shouldSucceed(`mkdir -p ${open}/hers/deep && chmod 0777 ${open}/hers ${open}/hers/deep && mv ${inHost}/thumbnails ${open}/thumbs`);
      await cmd.shouldSucceed(`echo x > ${open}/hers/deep/victim && echo x > ${open}/thumbs/victim && chmod 0644 ${open}/hers/deep/victim ${open}/thumbs/victim`);
      await asAnna.shouldSucceed(`mv ${open}/hers ${inHost}/hers && mv ${open}/thumbs ${inHost}/thumbnails`);
      await asAnna.shouldSucceed(`mv ${since} ${inHost}/moved.jpg && mv ${inHost}/moved.jpg ${inHost}/since-0.jpg`);
      await asAnna.shouldSucceed(`ln ${relinked} ${inHost}/relinked-0.jpg && rm ${relinked} && mv ${open}/box ${inHost}/box`);
      assertEquals((await undo(hosted.journal!)).failed, []);
      assertEquals(await ownerOf(`${host}/faces/one/crop`), 3400);
      assertEquals([await ownerOf(`${host}/since-0.jpg`), await ownerOf(`${host}/relinked-0.jpg`)], [0, 0]);
      assertEquals([await ownerOf(`${host}/hers/deep`), await ownerOf(`${host}/hers/deep/victim`), await ownerOf(`${host}/thumbnails/victim`)], [3400, 0, 0]);
      assertEquals([await ownerOf(`${host}/box`), await ownerOf(`${host}/box/inside`)], [0, 0]);
      assertEquals([await ownerOf(`${host}/faces`), await ownerOf(`${host}/faces/one`)], [3400, 3400]);
      assertEquals([await ownerOf(`${host}/under-0.jpg`), await ownerOf(`${host}/linked.jpg`), await ownerOf(linked)], [0, 0, 0]);
      assertEquals([await ownerOf(host), await ownerOf(`${host}/thumbnails`), await ownerOf(`${host}/thumbnails/grid`)], [3400, 3400, 3400]);
      // With them there she can file it again.
      assertEquals((await anna.execJson<StagingPromoteResult>('staging promote 2019-09-04 --name Again')).failed, []);

      // An undo cut off once the photo has moved gives it back when run again.
      const [cut] = await stagePhotos(vfs, BATCH, 'cut', 1, owner);
      const filed = await anna.execJson<AlbumAddResult>(`album add ${open} ${cut}`);
      await cmd.shouldSucceed(`mv ${open}/cut-0.jpg ${cut} && chown admin ${cut} && chmod 0644 ${cut}`);
      assertEquals([(await undo(filed.journal![0])).failed, await ownerOf(cut)], [[], 3400]);

      // Nor is one put in the place of a photo while it is given back.
      const [swapped] = await stagePhotos(vfs, BATCH, 'swapped', 1, { uid: 0, gid: 0 });
      const real2 = await vfs.get(ADMIN_ACCESS, swapped);
      const other = await openPicture('other');
      const racing = new Proxy(vfs, {
        get: (target, key) => {
          const value = Reflect.get(target, key);
          if (key !== 'updateMany') return typeof value === 'function' ? value.bind(target) : value;
          return async (...args: Parameters<typeof vfs.updateMany>) => {
            await vfs.rename(ADMIN_ACCESS, BATCH, 'swapped-0.jpg', BATCH, 'aside.jpg');
            await vfs.rename(ADMIN_ACCESS, open, 'other-0.jpg', BATCH, 'swapped-0.jpg');
            return await target.updateMany(...args);
          };
        },
      });
      const { given, failed } = await giveBack(racing, ADMIN_ACCESS, owner, [{ path: swapped, id: real2.id, access: { mode: 0o600, gid: owner.gid } }]);
      assertEquals([given.length, failed.length, await ownerOf(swapped), await vfs.exists(ADMIN_ACCESS, other)], [0, 1, 0, false]);

      // Nor is an album of the default owner's she makes a group of and promotes.
      const [bait] = await stagePhotos(vfs, BATCH, 'bait', 1, owner);
      const group = `${GROUPS}/2019-09-03`;
      await makeGroup(vfs, group, 'Bait', [bait], owner);
      await cmd.shouldSucceed(`chown admin ${group} && chmod 0777 ${group}`);
      await asAnna.shouldSucceed(`mkdir ${group}/files`);
      const promoted = await anna.execJson<StagingPromoteResult>('staging promote 2019-09-03 --name Bait');
      const { id } = await vfs.get(ADMIN_ACCESS, `${ALBUMS_ROOT}/Bait`);
      assertEquals(await vfs.exists(ADMIN_ACCESS, `${RECORDS}/${id}`), false);
      await anna.exec(`staging undo ${promoted.journal}`);
      const at = (await vfs.resolveIdPaths(ADMIN_ACCESS, [id])).get(id)?.[0];
      assertEquals([at === undefined ? 0 : await ownerOf(at), await ownerOf(bait)], [0, 3400]);
    });

    await t.step('an entry from before there were records is undone, and what the default owner holds stays theirs', async () => {
      const promote = async (slug: string, name: string, records?: (album: string) => Promise<void>) => {
        const photos = await stagePhotos(vfs, BATCH, name.toLowerCase(), 2, owner);
        await vfs.createTree(ADMIN_ACCESS, photos[0], [{ type: 'directory', name: 'thumbnails', props: { ...owner, mode: 0o750 } }]);
        await makeGroup(vfs, `${GROUPS}/${slug}`, name, photos, owner);
        const { journal } = await anna.execJson<StagingPromoteResult>(`staging promote ${slug} --name ${name}`);
        const album = `${ALBUMS_ROOT}/${name}`;
        assertEquals([(await vfs.get(ADMIN_ACCESS, album)).props.uid, (await vfs.get(ADMIN_ACCESS, `${album}/files/${name.toLowerCase()}-0.jpg`)).props.uid], [0, 0]);
        if (records) await records(album);
        else await cmd.shouldSucceed('rm -r /var/lib/archive/filed');
        return { photos, album, journal: journal! };
      };
      const owners = (photos: string[]) => Promise.all(photos.map(async (path) => (await vfs.get(ADMIN_ACCESS, path)).props.uid));

      const old = await promote('2019-10-01', 'Older');
      const [told] = (await undo(old.journal)).failed;
      assertStringIncludes(told.reason, 'staging-owner-repair --user anna --verbose');
      assertEquals(told.files, old.photos);
      assertEquals([await owners(old.photos), await vfs.exists(ADMIN_ACCESS, old.album)], [[0, 0], false]);
      const group = await vfs.get<{ autoAlbum: AutoAlbumMeta }>(ADMIN_ACCESS, `${GROUPS}/2019-10-01`);
      assertEquals([group.props.uid, group.props.mode & 0o777, group.attrs.autoAlbum.memberCount], [3400, 0o700, 2]);
      assertEquals((await readMembers(vfs, `${GROUPS}/2019-10-01`)).sort(), old.photos);
      // They wait for an administrator.
      assertEquals((await admin.execJson<StagingInitAnswer>('staging init --user anna')).users[0].givenBack, 0);
      assertEquals(await owners(old.photos), [0, 0]);
      const given = await admin.execJson<StagingOwnerRepairAnswer>('staging-owner-repair --user anna --apply --verbose');
      for (const photo of old.photos) assertEquals(given.paths!.includes(photo), true);
      assertEquals(await owners([...old.photos, `${old.photos[0]}/thumbnails`]), [3400, 3400, 3400]);

      // An administrator undoes one as she may, and gives them to her once they have looked.
      const other = await promote('2019-10-02', 'Eldest');
      const [asked] = (await admin.execJson<StagingUndoResult>(`staging undo ${other.journal} --user anna`)).failed;
      assertEquals([asked.files, await owners(other.photos)], [other.photos, [0, 0]]);
      await cmd.shouldSucceed('staging-owner-repair --user anna --apply');
      assertEquals(await owners([...other.photos, `${other.photos[0]}/thumbnails`]), [3400, 3400, 3400]);

      // Archive 0.22.22 recorded the files of a new album alone: what is under them comes back too.
      // What was made before the photo is not, wherever she puts it.
      const [older] = await stagePhotos(vfs, ALBUMS_ROOT, 'older', 1, { uid: 0, gid: 0 });
      await cmd.shouldSucceed(`chmod 0666 ${older}`);
      const album = await promote('2019-10-03', 'Late', async (path) => {
        const { id } = await vfs.get(ADMIN_ACCESS, path);
        const ids = await Promise.all([0, 1].map(async (n) => (await vfs.get(ADMIN_ACCESS, `${path}/files/late-${n}.jpg`)).id));
        await cmd.shouldSucceed(`rm /var/lib/archive/filed/* && echo '${JSON.stringify({ uid: 3400, files: ids })}' > /var/lib/archive/filed/${id}`);
      });
      await cmd.shouldSucceed(`chmod 0777 ${ALBUMS_ROOT}/Late/files/late-0.jpg`);
      await asAnna.shouldSucceed(`mv ${older} ${ALBUMS_ROOT}/Late/files/late-0.jpg/older.jpg`);
      assertEquals((await undo(album.journal)).failed, []);
      assertEquals(await owners([`${album.photos[0]}/older.jpg`]), [0]);
      assertEquals(await owners([...album.photos, `${album.photos[0]}/thumbnails`]), [3400, 3400, 3400]);
    });

    await t.step('an administrator undoes her entry by its plan only while it is as the server recorded it', async () => {
      const undoFor = (id: string) => admin.execJson<StagingUndoResult>(`staging undo ${id} --user anna`);
      const propsOf = async (path: string) => {
        const { uid, gid, mode, acl } = (await vfs.get(ADMIN_ACCESS, path)).props;
        return [uid, gid, mode & 0o777, acl ?? []];
      };
      const write = (id: string, plan: unknown) => asAnna.shouldSucceed(`printf '%s' '${JSON.stringify(plan)}' > ${STAGING}/journal/${id}`);
      const forge = async (id: string, plan: unknown, more: Record<string, unknown> = {}) => {
        await write(id, plan);
        const attrs = {
          inbox: 'anna',
          category: 'inbox',
          action: 'file',
          files: 1,
          summary: '1 file → Holiday',
          groups: [],
          at: new Date().toISOString(),
          state: 'done',
          ...more,
        };
        await asAnna.shouldSucceed(`attrs -J 'stagingJournal=${JSON.stringify(attrs)}' ${STAGING}/journal/${id}`);
      };
      const closed = `${ALBUMS_ROOT}/Closed`;
      await cmd.shouldSucceed(`mknode -t album ${closed} && chmod 0700 ${closed}`);
      const [secret] = await stagePhotos(vfs, closed, 'secret', 1, { uid: 0, gid: 0 });
      await cmd.shouldSucceed(`chmod 0600 ${secret}`);
      const { id: secretId } = await vfs.get(ADMIN_ACCESS, secret);
      const steal = { id: secretId, from: `${BATCH}/secret-0.jpg`, to: secret, mode: 0o600, gid: owner.gid, acl: [{ uid: 3400, mode: 6 }] };

      // One she wrote herself, naming a picture she cannot read.
      await forge('01HZXY7Z9ABCDEFG8JKMNPQRW0', { kind: 'filed', moves: [steal], groups: [] });
      const told = (await admin.exec('staging undo 01HZXY7Z9ABCDEFG8JKMNPQRW0 --user anna')).error ?? '';
      assertStringIncludes(told, 'anna may not move these files');
      assertStringIncludes(told, `(${secret})`);
      assertEquals(await propsOf(secret), [0, 0, 0o600, []]);
      assertEquals(
        (await vfs.get<{ stagingJournal: { undoneAt?: string } }>(ADMIN_ACCESS, `${STAGING}/journal/01HZXY7Z9ABCDEFG8JKMNPQRW0`)).attrs.stagingJournal.undoneAt,
        undefined,
      );

      // A true one of an administrator's, filed where she may change nothing, with the picture added to it.
      const [mine] = await stagePhotos(vfs, BATCH, 'filed', 1, owner);
      const before = await propsOf(mine);
      const [real] = (await admin.execJson<AlbumAddResult>(`album add ${closed} ${mine}`)).journal!;
      const plan = await anna.execJson<{ moves: unknown[] }>(`cat ${STAGING}/journal/${real}`);
      await write(real, { ...plan, moves: [...plan.moves, steal] });
      await admin.exec(`staging undo ${real} --user anna`);
      assertEquals([await vfs.exists(ADMIN_ACCESS, mine), await propsOf(secret)], [false, [0, 0, 0o600, []]]);
      await write(real, plan);
      // As it was made, it is undone whole.
      assertEquals([(await undoFor(real)).failed, await propsOf(mine)], [[], before]);

      // The groups an entry names are put back with her authority too.
      const snapshot = {
        path: '/etc/forged',
        id: secretId,
        attrs: {},
        props: { uid: 3400, gid: owner.gid, mode: 0o700 },
        links: [{ name: 'a', target: mine, id: (await vfs.get(ADMIN_ACCESS, mine)).id }],
        emptied: true,
      };
      await forge('01HZXY7Z9ABCDEFG8JKMNPQRW1', { kind: 'groups', albums: '/etc', groups: [snapshot] }, { action: 'edit' });
      await forge('01HZXY7Z9ABCDEFG8JKMNPQRW2', { kind: 'trashed', home: '/home/admin', batches: [], groups: [snapshot] }, { action: 'discard' });
      await forge('01HZXY7Z9ABCDEFG8JKMNPQRW3', { kind: 'filed', moves: [], groups: [snapshot] });
      for (const n of [1, 2, 3]) await admin.exec(`staging undo 01HZXY7Z9ABCDEFG8JKMNPQRW${n} --user anna`);
      assertEquals(await vfs.exists(ADMIN_ACCESS, '/etc/forged'), false);

      // Her own discard and edit an administrator undoes as before.
      const [gone] = await stagePhotos(vfs, BATCH, 'gone', 1, owner);
      const dropped = await anna.execJson<StagingDiscardResult>(`staging discard ${gone}`);
      assertEquals([(await undoFor(dropped.journal!)).restoredFiles, await vfs.exists(ADMIN_ACCESS, gone)], [1, true]);
      const byAdmin = await admin.execJson<StagingDiscardResult>(`staging discard ${gone}`);
      assertEquals([(await undoFor(byAdmin.journal!)).restoredFiles, await vfs.exists(ADMIN_ACCESS, gone)], [1, true]);

      // A new album of an administrator's, made of her group and of a part of it, comes back.
      for (const [slug, except] of [['2019-12-01', false], ['2019-12-02', true]] as const) {
        const photos = await stagePhotos(vfs, BATCH, `new-${slug}`, 2, owner);
        await makeGroup(vfs, `${GROUPS}/${slug}`, 'New', photos, owner);
        const made = await admin.execJson<StagingPromoteResult>(`staging promote ${GROUPS}/${slug} --name New ${except ? `--except ${photos[1]}` : ''}`);
        assertEquals((await undoFor(made.journal!)).failed, []);
        assertEquals([(await propsOf(photos[0]))[0], await vfs.exists(ADMIN_ACCESS, made.album!.path), (await readMembers(vfs, `${GROUPS}/${slug}`)).length], [
          3400,
          false,
          2,
        ]);
      }

      // With no record, in an album she may only look at: once an administrator has moved her photos back, the rest is undone.
      const old = await stagePhotos(vfs, BATCH, 'aged', 1, owner);
      await makeGroup(vfs, `${GROUPS}/2019-12-03`, 'Aged', old, owner);
      const aged = (await anna.execJson<StagingPromoteResult>('staging promote 2019-12-03 --name Aged')).journal!;
      await cmd.shouldSucceed(`rm -r /var/lib/archive/filed && chmod -R 0755 ${ALBUMS_ROOT}/Aged`);
      assertStringIncludes((await admin.exec(`staging undo ${aged} --user anna`)).error ?? '', 'staging-owner-repair --user anna');
      await cmd.shouldSucceed(`mv ${ALBUMS_ROOT}/Aged/files/aged-0.jpg ${old[0]} && staging-owner-repair --user anna --apply`);
      assertEquals((await undoFor(aged)).failed, []);
      assertEquals([await readMembers(vfs, `${GROUPS}/2019-12-03`), (await propsOf(old[0]))[0]], [old, 3400]);

      // While she is the default owner herself, whose the files were needs no record, but the entry has one.
      await cmd.shouldSucceed('config set CFG_DEFAULT_ACCESS_OWNER anna');
      const [hers] = await stagePhotos(vfs, BATCH, 'hers', 1, owner);
      const [own] = (await admin.execJson<AlbumAddResult>(`album add ${closed} ${hers}`)).journal!;
      assertEquals([(await undoFor(own)).failed, (await propsOf(hers))[0]], [[], 3400]);
      // What was not hers then is not once someone else is.
      const [lent] = await stagePhotos(vfs, BATCH, 'lent-out', 1, { uid: 0, gid: 0 });
      const [other] = (await admin.execJson<AlbumAddResult>(`album add ${closed} ${lent}`)).journal!;
      await cmd.shouldSucceed('config set CFG_DEFAULT_ACCESS_OWNER admin');
      assertEquals([(await undoFor(other)).failed[0].files, (await propsOf(lent))[0]], [[lent], 0]);
      await cmd.shouldSucceed(`rm ${lent}`);

      // Another member's entry, reached through a link in place of her journal, is not hers.
      await cmd.shouldSucceed('user-create carl --uid 3800 && user-passwd carl --new-password secret2 && staging init --user carl');
      const carls = '/home/carl/staging/files/inbox/walk';
      await cmd.shouldSucceed(`mkdir ${carls} && chown carl ${carls}`);
      const [walk] = await stagePhotos(vfs, carls, 'walk', 1, { uid: 3800, gid: owner.gid });
      const [his] = (await admin.execJson<AlbumAddResult>(`album add ${closed} ${walk}`)).journal!;
      await asAnna.shouldSucceed(`mv ${STAGING}/journal ${STAGING}/journal-aside && ln -s /home/carl/staging/journal ${STAGING}/journal`);
      await admin.exec(`staging undo ${his} --user anna`);
      assertEquals(await vfs.exists(ADMIN_ACCESS, walk), false);
      await asAnna.shouldSucceed(`rm ${STAGING}/journal && mv ${STAGING}/journal-aside ${STAGING}/journal`);
    });

    await t.step("staging init gives her what was hers when she filed it, and no picture of the default owner's she moved there", async () => {
      const ownerOf = async (path: string) => (await vfs.get(ADMIN_ACCESS, path)).props.uid;
      const init = async (args = '') => (await admin.execJson<StagingInitAnswer>(`staging init --all ${args}`)).users.find((each) => each.user === 'anna')!;
      const library = `${ALBUMS_ROOT}/Open`;
      await cmd.shouldSucceed(`mkdir -p ${library} && chmod 0777 ${library}`);
      const [picture, under, hidden] = await stagePhotos(vfs, library, 'theirs', 3, { uid: 0, gid: 0 });
      await cmd.shouldSucceed(`chmod 0666 ${picture} ${under}`);

      const mine = await stagePhotos(vfs, BATCH, 'half', 2, owner);
      const ids = await Promise.all(mine.map(async (path) => (await vfs.get(ADMIN_ACCESS, path)).id));
      await makeGroup(vfs, `${GROUPS}/2019-11-01`, 'Half', mine, owner);
      await anna.execJson<StagingPromoteResult>('staging promote 2019-11-01 --name Half');
      const files = `${ALBUMS_ROOT}/Half/files`;
      assertEquals(await ownerOf(`${files}/half-0.jpg`), 0);

      // As an undo that was cut off leaves them: back, and still the default owner's.
      await cmd.shouldSucceed(`mkdir ${files}/half-0.jpg/faces && mv ${hidden} ${files}/half-0.jpg/closed.jpg && chmod 0600 ${files}/half-0.jpg/closed.jpg`);
      await cmd.shouldSucceed(`mv ${files}/half-0.jpg ${files}/half-1.jpg ${BATCH}`);
      await asAnna.shouldSucceed(`mv ${picture} ${BATCH}/taken.jpg`);
      await asAnna.shouldSucceed(`mkdir ${BATCH}/mine && mv ${under} ${BATCH}/mine/taken.jpg`);
      assertEquals((await init('--dry-run')).givenBack, 2);
      assertEquals(await ownerOf(mine[0]), 0);
      assertEquals((await init()).givenBack, 2);
      assertEquals(await Promise.all(mine.map(ownerOf)), [3400, 3400]);
      assertEquals(await Promise.all(mine.map(async (path) => (await vfs.get(ADMIN_ACCESS, path)).id)), ids);
      assertEquals([await ownerOf(`${mine[0]}/faces`), await ownerOf(`${mine[0]}/closed.jpg`)], [3400, 0]);
      assertEquals([await ownerOf(`${BATCH}/taken.jpg`), await ownerOf(`${BATCH}/mine/taken.jpg`)], [0, 0]);
      assertEquals((await init()).givenBack, 0);
      await cmd.shouldSucceed(`rm -r ${BATCH}/taken.jpg ${BATCH}/mine`);
    });

    await t.step('a staged softlink, or a path through one, is not filed; it is discarded, and goes along in a folder', async () => {
      const away = '/home/anna/away';
      const [toFolder, toFile, nowhere] = ['to-away', 'to-away-photo', 'to-nowhere'].map((name) => `${BATCH}/${name}`);
      const [photo] = await stagePhotos(vfs, BATCH, 'near', 1, owner);
      await asAnna.shouldSucceed(`mkdir -p ${away}/deep`);
      const [far] = await stagePhotos(vfs, away, 'far', 1, owner);
      const [deep] = await stagePhotos(vfs, `${away}/deep`, 'deeper', 1, owner);
      await asAnna.shouldSucceed(`ln -s ${away} ${toFolder} && ln -s ${far} ${toFile} && ln -s ${away}/gone ${nowhere}`);
      await cmd.shouldSucceed(`mknode -t album ${ALBUMS_ROOT}/Refusing && chmod 0777 ${ALBUMS_ROOT}/Refusing`);
      await makeGroup(vfs, `${GROUPS}/2019-08-01`, 'Whole', [photo], owner);
      const all =
        async () => [await listing(vfs, BATCH), await listing(vfs, away), await listing(vfs, `${away}/deep`), await listing(vfs, GROUPS), await listing(vfs, ALBUMS_ROOT)];
      const entries = async () => (await vfs.children(ADMIN_ACCESS, `${STAGING}/journal`)).length;
      const before = [await all(), await entries()];
      const refused = async (command: string, says: string, leadsTo: string) => {
        assertStringIncludes(
          (await anna.exec(command)).error ?? '',
          `nothing was filed: ${says}, which leads to ${leadsTo}; file what it leads to instead, or discard the link`,
        );
      };
      const past = (path: string) => `${toFolder}/${path} is reached through the link ${toFolder}`;

      for (const target of [`${ALBUMS_ROOT}/Refusing`, `${ALBUMS_ROOT}/New`]) {
        const create = target.endsWith('New') ? ' --create' : '';
        await refused(`album add ${target} ${photo} ${toFile}${create}`, `${toFile} is a link`, far);
        await refused(`album add ${target} ${photo} ${toFolder}${create}`, `${toFolder} is a link`, away);
        await refused(`album add ${target} ${photo} ${nowhere}${create}`, `${nowhere} is a link`, `${away}/gone`);
        await refused(`album add ${target} ${photo} ${toFolder}/far-0.jpg${create}`, past('far-0.jpg'), away);
        await refused(`album add ${target} ${toFolder}/deep/deeper-0.jpg${create}`, past('deep/deeper-0.jpg'), away);
      }
      assertEquals([await all(), await entries()], before);

      // A group somebody put such a path in; accept refuses before the first group is filed.
      await makeGroup(vfs, `${GROUPS}/2019-08-02`, 'Through', [`${toFolder}/far-0.jpg`], owner);
      const grouped = [await all(), await entries()];
      await refused(`staging promote 2019-08-02 --name Through`, past('far-0.jpg'), away);
      await refused(`staging promote 2019-08-02 --into ${ALBUMS_ROOT}/Refusing`, past('far-0.jpg'), away);
      await refused(`staging accept 2019-08-01 2019-08-02 --confidence low`, past('far-0.jpg'), away);
      assertEquals([await all(), await entries()], grouped);

      const gone = await anna.execJson<StagingDiscardResult>(`staging discard ${toFile} ${toFolder} ${nowhere}`);
      assertEquals(gone.failed, []);
      assertEquals((await listing(vfs, BATCH)).filter((each) => each.name.startsWith('to-')), []);
      assertEquals([await vfs.exists(ADMIN_ACCESS, far), await vfs.exists(ADMIN_ACCESS, deep)], [true, true]);

      const holding = `${BATCH}/holding`;
      await asAnna.shouldSucceed(`mkdir ${holding} && ln -s ${far} ${holding}/far.jpg`);
      const filed = (await anna.execJson<AlbumAddResult>(`album add ${ALBUMS_ROOT}/Refusing ${holding}`)).journal![0];
      assertEquals((await vfs.get(ADMIN_ACCESS, `${ALBUMS_ROOT}/Refusing/holding/far.jpg`, { follow: false })).props.softlink, far);
      assertEquals((await undo(filed)).failed, []);
      assertEquals((await vfs.get(ADMIN_ACCESS, `${holding}/far.jpg`, { follow: false })).props.softlink, far);
      await cmd.shouldSucceed(`rm -r ${holding} ${GROUPS}/2019-08-01 ${photo} ${away}`);
    });

    await t.step('a softlink an earlier release filed is undone as itself: what it leads to keeps its sharing and its owner', async () => {
      const accessOf = async (path: string) => {
        const { uid, gid, mode, acl } = (await vfs.get(ADMIN_ACCESS, path, { follow: false })).props;
        return [uid, gid, mode, acl ?? []];
      };
      const priv = '/home/anna/letters';
      await asAnna.shouldSucceed(`mkdir -p ${priv}/old && echo x > ${priv}/a.txt && echo x > ${priv}/old/b.txt && echo x > ${priv}.txt`);
      await asAnna.shouldSucceed(`chmod 0600 ${priv}/a.txt ${priv}/old/b.txt ${priv}.txt && chmod 0700 ${priv}/old ${priv}`);
      const led = [priv, `${priv}/a.txt`, `${priv}/old`, `${priv}/old/b.txt`, `${priv}.txt`];
      const links = ['to-folder', 'to-file'].map((name) => `${BATCH}/${name}`);
      await asAnna.shouldSucceed(`ln -s ${priv} ${links[0]} && ln -s ${priv}.txt ${links[1]}`);
      const [photo] = await stagePhotos(vfs, BATCH, 'beside', 1, owner);
      const all = (paths: string[]) => Promise.all(paths.map(accessOf));
      const before = await all([...led, ...links, photo]);

      const album = `${ALBUMS_ROOT}/Linked`;
      await cmd.shouldSucceed(`mknode -t album ${album} && access-set ${album} --group users --mode 0777`);
      // As archive up to 0.22.23 filed them: the links as they are, in the entry and in the server's record of it.
      const file = async (paths: string[]) => {
        const [beside] = await stagePhotos(vfs, BATCH, 'filed-with', 1, owner);
        const plain = paths.filter((path) => !links.some((link) => path === link || path.startsWith(`${link}/`)));
        const id = (await anna.execJson<AlbumAddResult>(`album add ${album} ${[beside, ...plain].join(' ')}`)).journal![0];
        const at = `${STAGING}/journal/${id}`;
        const plan = await anna.execJson<{ moves: Record<string, unknown>[] }>(`cat ${at}`);
        const own = plan.moves.find((move) => move.from === beside)!;
        const moves = plan.moves.filter((move) => move !== own);
        for (const from of paths.filter((path) => !plain.includes(path))) {
          const to = `${album}/${from.split('/').pop()}`;
          const { id, props } = await vfs.get(ADMIN_ACCESS, from, { readlink: true });
          moves.push({ id, from, to, mode: props.mode, gid: props.gid, acl: props.acl });
          if (props.softlink === undefined) await asAnna.shouldSucceed(`access-set -L --reference ${album} ${from}`);
          const [moved] = await vfs.renameMany({ ...ADMIN_ACCESS, ...owner, admin: false, seesHidden: true }, [{ from, to }], { failIfExists: true });
          if (moved.status === 'rejected') throw moved.reason;
        }
        await asAnna.shouldSucceed(`rm ${album}/filed-with-0.jpg && echo '${JSON.stringify({ ...plan, moves })}' > ${at}`);
        const record = `/var/lib/archive/filed/${(await vfs.get(ADMIN_ACCESS, at)).id}`;
        const known = await admin.execJson<Record<string, unknown>>(`cat ${record}`);
        await cmd.shouldSucceed(`echo '${JSON.stringify({ ...known, files: moves.map((move) => move.id) })}' > ${record}`);
        return id;
      };
      const entry = await file([...links, photo]);
      const filed = links.map((link) => link.replace(BATCH, album));
      assertEquals(await all([...led, ...filed]), before.slice(0, -1));
      assertEquals((await accessOf(`${album}/beside-0.jpg`))[2], 0o777);
      assertEquals((await undo(entry)).failed, []);
      assertEquals(await all([...led, ...links, photo]), before);

      // Links alone, and the default owner's by the time they come back: they are hers again, and nothing they lead to changes.
      const alone = await file(links);
      await cmd.shouldSucceed(`echo x > ${priv}/admins.txt && chmod 0600 ${priv}/admins.txt`);
      const admins = await accessOf(`${priv}/admins.txt`);
      await vfs.updateMany(ADMIN_ACCESS, filed, { follow: false, props: { uid: 0 } });
      assertEquals((await undo(alone)).failed, []);
      assertEquals(await all([...led, ...links]), before.slice(0, -1));
      assertEquals(await accessOf(`${priv}/admins.txt`), admins);

      // What a link leads to was hidden since: it stays so, and so does the link.
      const seeing = await testCtx.server.createShellClient({ username: 'anna', password: 'secret1' });
      clients.push(seeing);
      await testCommands(seeing).shouldSucceed('hidden on --password=secret1');
      const last = await file([links[1]]);
      await testCommands(seeing).shouldSucceed(`access-set ${priv}.txt --hide`);
      assertEquals((await seeing.execJson<StagingUndoResult>(`staging undo ${last}`)).failed, []);
      const isHidden = async (path: string) => isHiddenMode((await accessOf(path))[2] as number);
      assertEquals([await isHidden(`${priv}.txt`), await isHidden(links[1])], [true, true]);
      // Hidden when the link was filed, and shown since: the link is shown too (EIN-2553).
      const shown = await file([links[1]]);
      await testCommands(seeing).shouldSucceed(`access-set ${priv}.txt --unhide`);
      assertEquals((await seeing.execJson<StagingUndoResult>(`staging undo ${shown}`)).failed, []);
      assertEquals([await isHidden(`${priv}.txt`), await isHidden(links[1])], [false, false]);
      assertEquals(await accessOf(`${priv}.txt`), before[4]);

      // The link and what it leads to filed together, and hidden in the album: shown again together.
      const pair = `${BATCH}/to-beside`;
      await asAnna.shouldSucceed(`ln -s ${photo} ${pair}`);
      links.push(pair);
      const both = await file([pair, photo]);
      await testCommands(seeing).shouldSucceed(`access-set ${album}/beside-0.jpg --hide`);
      assertEquals(await isHidden(`${album}/to-beside`), true);
      assertEquals((await seeing.execJson<StagingUndoResult>(`staging undo ${both}`)).failed, []);
      assertEquals([await isHidden(photo), await isHidden(pair)], [false, false]);

      // Where a hidden link leads is not said to who does not see it.
      await testCommands(seeing).shouldSucceed(`access-set ${priv}.txt --hide`);
      const blind = (await anna.exec(`album add ${album} ${links[1]}`)).error ?? '';
      assertStringIncludes(blind, `${links[1]} is a link; file`);
      assertEquals(blind.includes(`${priv}.txt`), false);
      await testCommands(seeing).shouldSucceed(`access-set ${priv}.txt --unhide`);

      // Filed by a path through a link: back, but its sharing cannot be set there, which is said (EIN-2552).
      const through = await file([`${links[0]}/a.txt`]);
      const told = await undo(through);
      assertEquals([told.restoredFiles, told.failed.map((each) => each.files)], [1, [[`${links[0]}/a.txt`]]]);
      assertStringIncludes(told.failed[0].reason, 'who can see them');
      assertEquals(await vfs.exists(ADMIN_ACCESS, `${priv}/a.txt`), true);
      await asAnna.shouldSucceed(`rm ${links.join(' ')} ${photo}`);
    });

    await t.step('what a filed folder holds comes back hers when its album went to the default owner, but for what was not', async () => {
      const ownerOf = async (path: string) => (await vfs.get(ADMIN_ACCESS, path)).props.uid;
      const dir = `${BATCH}/trip`;
      await asAnna.shouldSucceed(`mkdir -p ${dir}/deep`);
      const [photo, twin] = await stagePhotos(vfs, `${dir}/deep`, 'trip', 2, owner);
      const [foreign] = await stagePhotos(vfs, dir, 'foreign', 1, { uid: 0, gid: 0 });
      await vfs.createTree(ADMIN_ACCESS, photo, [{ type: 'directory', name: 'thumbnails', props: { ...owner, mode: 0o750 } }]);
      await vfs.update(ADMIN_ACCESS, photo, { props: { mode: 0o640 } });
      const album = `${ALBUMS_ROOT}/Trip`;
      await cmd.shouldSucceed(`mknode -t album ${album} && chmod 0777 ${album}`);
      const entry = (await anna.execJson<AlbumAddResult>(`album add ${album} ${dir}`)).journal![0];
      const node = (await vfs.get(ADMIN_ACCESS, `${STAGING}/journal/${entry}`)).id;
      await cmd.shouldSucceed(`chown -r admin ${album} && chmod -R 0777 ${album}`);
      await cmd.shouldSucceed(`ln ${album}/trip/deep/trip-1.jpg ${ALBUMS_ROOT}/twin.jpg`);
      // An undo cut off once the folder was hers, before what it holds.
      await cmd.shouldSucceed(`mv ${album}/trip ${dir} && chown anna ${dir} && chmod 0750 ${dir}`);
      assertEquals((await undo(entry)).failed.map((each) => each.files), [[twin]]);
      assertEquals(await Promise.all([dir, `${dir}/deep`, photo, `${photo}/thumbnails`].map(ownerOf)), [3400, 3400, 3400, 3400]);
      // Private: only an undo that brings the folder back gives what is in it its own sharing.
      assertEquals((await vfs.get(ADMIN_ACCESS, photo)).props.mode & 0o777, 0o600);
      assertEquals([await ownerOf(foreign), await ownerOf(twin)], [0, 0]);

      // What could not be given yet is once its other name is gone.
      assertEquals(await vfs.exists(ADMIN_ACCESS, `/var/lib/archive/filed/${node}`), true);
      await cmd.shouldSucceed(`rm ${ALBUMS_ROOT}/twin.jpg`);
      await cmd.shouldSucceed('staging init --user anna');
      assertEquals([await ownerOf(foreign), await ownerOf(twin)], [0, 3400]);

      // Hers in a folder that is not.
      const lent = `${BATCH}/lent`;
      await cmd.shouldSucceed(`mkdir ${lent} && chmod 0777 ${lent}`);
      const [hers] = await stagePhotos(vfs, lent, 'lent', 1, owner);
      const second = (await anna.execJson<AlbumAddResult>(`album add ${album} ${lent}`)).journal![0];
      await cmd.shouldSucceed(`chown -r admin ${album}/lent && chmod -R 0777 ${album}/lent`);
      // Cut off before anything in it was given back.
      await cmd.shouldSucceed(`mv ${album}/lent ${lent}`);
      assertEquals((await undo(second)).failed, []);
      assertEquals([await ownerOf(lent), await ownerOf(hers)], [0, 3400]);

      const whole = `${BATCH}/whole`;
      await asAnna.shouldSucceed(`mkdir ${whole}`);
      const [inWhole] = await stagePhotos(vfs, whole, 'whole', 1, owner);
      await vfs.update(ADMIN_ACCESS, inWhole, { props: { mode: 0o640 } });
      const uncut = (await anna.execJson<AlbumAddResult>(`album add ${album} ${whole}`)).journal![0];
      await cmd.shouldSucceed(`chown -r admin ${album}/whole && chmod -R 0777 ${album}/whole`);
      assertEquals((await undo(uncut)).failed, []);
      assertEquals([await ownerOf(whole), await ownerOf(inWhole), (await vfs.get(ADMIN_ACCESS, inWhole)).props.mode & 0o777], [3400, 3400, 0o640]);

      // One that is hers all along, and in another folder too, is not said to be the default owner's.
      const [both] = await stagePhotos(vfs, BATCH, 'both', 1, owner);
      const third = (await anna.execJson<AlbumAddResult>(`album add ${ALBUMS_ROOT}/Both ${both} --create`)).journal![0];
      await cmd.shouldSucceed(`chown -r anna ${ALBUMS_ROOT}/Both && mkdir ${ALBUMS_ROOT}/Zoo && ln ${ALBUMS_ROOT}/Both/both-0.jpg ${ALBUMS_ROOT}/Zoo/both.jpg`);
      const told = (await undo(third)).failed;
      assertEquals(told.filter((each) => each.reason.includes('default owner')), []);
      assertEquals(await ownerOf(`${ALBUMS_ROOT}/Zoo/both.jpg`), 3400);
    });

    // Last, as it signs her out.
    await t.step('an administrator is told that her account is disabled, since her entries are undone as her', async () => {
      const [left] = await stagePhotos(vfs, BATCH, 'dropped', 1, owner);
      const last = (await anna.execJson<StagingDiscardResult>(`staging discard ${left}`)).journal!;
      await cmd.shouldSucceed('user-disable anna');
      assertStringIncludes((await admin.exec(`staging undo ${last} --user anna`)).error ?? '', 'user-enable anna');
      await cmd.shouldSucceed('user-enable anna');
      assertEquals((await admin.execJson<StagingUndoResult>(`staging undo ${last} --user anna`)).failed, []);
    });
  } finally {
    for (const client of clients) client.close();
    await testCtx.teardown();
  }
});
