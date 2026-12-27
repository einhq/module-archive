/**
 * The decisions as the inbox's owner makes them, not an administrator: Anna Andersson promotes,
 * discards and files her own organizer-made groups, lists her journal and undoes each
 * decision. A promote of a photo she may not move changes nothing; one that fails part-way leaves a
 * `partial` entry that undoes what it did. A group promoted to the library's default owner comes back
 * to her with its photos, which she can file again; a photo of a person she may only look at is filed
 * too; a journal entry she writes herself is
 * undone with no more than her own authority.
 */
import { ALBUMS_ROOT } from '@archive/paths';
import type { AlbumAddResult } from '@archive/media/api';
import type { StagingDiscardResult, StagingJournalPage, StagingPromoteResult, StagingUndoResult } from '@archive/staging/api';
import { type AutoAlbumMeta, memberKeyOf } from '@archive/staging/auto-album';
import { assertEquals, assertStringIncludes } from '@std/assert';
import { MODE_HIDDEN } from '@ein/client';
import { ADMIN_ACCESS, createTestContext, type ShellClient, testCommands } from '@ein/testing';
import { listing, makeGroup, readMembers, stagePhotos } from './decisions-fixture.ts';

const testCtx = createTestContext({ modules: ['archive'] });

const STAGING = '/home/anna/staging';
const BATCH = `${STAGING}/files/inbox/upload-2019-06-14`;
const GROUPS = `${STAGING}/albums/inbox`;

Deno.test({ name: 'the inbox owner decides and undoes', sanitizeResources: false, sanitizeOps: false }, async (t) => {
  const { vfs } = await testCtx.setup();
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

      // An album the default owner holds comes to her, and without the attr.
      await asAnna.shouldSucceed(`album create ${ALBUMS_ROOT}/Picnic`);
      const picnic = await vfs.get(ADMIN_ACCESS, `${ALBUMS_ROOT}/Picnic`);
      assertEquals(picnic.props.uid, 0);
      const picked = await forge('01HZXY7Z9ABCDEFG8JKMNPQRS1', `${ALBUMS_ROOT}/Picnic`, `${GROUPS}/picnic`, { uid: 3400, gid: home.props.gid, mode: 0o700 });
      assertStringIncludes(picked ?? '', 'change routingKey');
      assertEquals([(await node(picnic.id)).props.uid, (await node(picnic.id)).attrs.routingKey], [3400, undefined]);

      // Another member's album she may write is not hers to take.
      await cmd.shouldSucceed('user-create bo --uid 3500');
      await cmd.shouldSucceed(`mkdir ${ALBUMS_ROOT}/Bo && chown bo ${ALBUMS_ROOT}/Bo && chmod 0777 ${ALBUMS_ROOT}/Bo`);
      const bo = await vfs.get(ADMIN_ACCESS, `${ALBUMS_ROOT}/Bo`);
      const taken = await forge('01HZXY7Z9ABCDEFG8JKMNPQRS2', `${ALBUMS_ROOT}/Bo`, `${GROUPS}/bo`, { uid: 3400, gid: home.props.gid, mode: 0o700 });
      assertStringIncludes(taken ?? '', `${ALBUMS_ROOT}/Bo is not the library's default owner's, to take back`);
      assertEquals([(await node(bo.id)).props.uid, await vfs.exists(ADMIN_ACCESS, `${ALBUMS_ROOT}/Bo`)], [3500, true]);
    });
  } finally {
    for (const client of clients) client.close();
    await testCtx.teardown();
  }
});
