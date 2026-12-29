/**
 * An undo by the audit trail writes as the server, so it must give a member nothing of anybody else's: a
 * file put in a folder that also lies under their photo, a file its owner has closed, a copy left in staging. It
 * also holds the category's lock, so nothing of the member's own may keep it, and one that moves nothing
 * back can be run again.
 */
import { ALBUMS_ROOT } from '@archive/paths';
import type { AlbumAddResult } from '@archive/media/api';
import type { StagingPromoteResult } from '@archive/staging/api';
import { assertEquals, assertStringIncludes } from '@std/assert';
import { ADMIN_ACCESS } from '@ein/testing';
import { stoppedAfter } from './audited-store.ts';
import { listing, makeGroup, readMembers, stagePhotos } from './decisions-fixture.ts';
import { BATCH, GROUPS, isUndone, STAGING, withLibrary } from './trail-fixture.ts';

Deno.test(
  { name: "an undo gives a member nothing of anybody else's, and waits for nothing of theirs", sanitizeResources: false, sanitizeOps: false },
  (t) =>
    withLibrary(async ({ vfs, anna, cmd, asAnna, owner, lake, lakes, undo, entryOf }) => {
      const album = `${ALBUMS_ROOT}/Harbour`;
      await asAnna.shouldSucceed(`mknode -t album ${album} && access-set ${album} --mode=0755 -m g:users:rx`);
      const add = async (files: string[]) => (await anna.execJson<AlbumAddResult>(`album add ${album} ${files.join(' ')}`)).journal![0];
      const sharedAs = async (path: string) => {
        const { uid, gid, mode, acl } = (await vfs.get(ADMIN_ACCESS, path)).props;
        return { uid, gid, mode: mode & 0o777, acl: acl ?? [] };
      };

      await t.step("what is put in someone else's folder that has a name under a photo too is not theirs, named so before the filing or after", async () => {
        const common = `${ALBUMS_ROOT}/Common`;
        await cmd.shouldSucceed(`mkdir ${common} && chown archive ${common} && chmod 0777 ${common}`);
        const open = await sharedAs(common);
        for (const when of ['before', 'after']) {
          const [photo] = await stagePhotos(vfs, BATCH, `cave-${when}`, 1, owner);
          const filed = `${album}/${photo.slice(BATCH.length + 1)}`;
          await asAnna.shouldSucceed(`chmod 0700 ${photo}`);
          if (when === 'before') await asAnna.shouldSucceed(`ln ${common} ${photo}/sub`);
          const entry = await add([photo]);
          if (when === 'after') await asAnna.shouldSucceed(`ln ${common} ${filed}/sub`);
          await vfs.createTree(ADMIN_ACCESS, common, [
            { type: 'file', name: `closed-${when}`, props: { uid: 3300, gid: 3300, mode: 0o600 } },
            { type: 'file', name: `open-${when}`, props: { uid: 3300, gid: 1002, mode: 0o644 } },
          ]);
          // A new file has its folder's access list.
          await cmd.shouldSucceed(`access-set ${common}/closed-${when} -b --mode=0600`);
          const before = [open, await sharedAs(`${common}/closed-${when}`), await sharedAs(`${common}/open-${when}`)];
          assertEquals((await undo(entry)).failed, []);
          assertEquals([await sharedAs(common), await sharedAs(`${common}/closed-${when}`), await sharedAs(`${common}/open-${when}`)], before, when);
          await asAnna.shouldFail(`cat ${photo}/sub/closed-${when}`);
        }
      });

      await t.step('what was made under a photo and she may not read stays its maker’s, and anything else is hers', async () => {
        const [photo] = await stagePhotos(vfs, BATCH, 'moor', 1, owner);
        await makeGroup(vfs, `${GROUPS}/2019-08-01`, 'Moor', [photo], owner);
        const { album: made, journal } = await anna.execJson<StagingPromoteResult>('staging promote 2019-08-01');
        const under = (name: string, gid: number, mode: number) => ({ type: 'file' as const, name, props: { uid: 3300, gid, mode } });
        await vfs.createTree(ADMIN_ACCESS, `${made!.path}/files/moor-0.jpg`, [under('closed', 3300, 0o600), under('group', 3300, 0o640), under('face', 1002, 0o644), {
          ...under('shut', 3300, 0o700),
          type: 'directory' as const,
          children: [under('inner', 1002, 0o644)],
        }]);
        // As when the album is given the sharing it has already: nothing changes on it, but on this.
        await cmd.shouldSucceed(`access-set ${made!.path}/files/moor-0.jpg/face --mode=0755`);
        assertEquals((await undo(journal!)).failed, []);
        const owners = await Promise.all(['closed', 'group', 'shut/inner', 'face'].map(async (name) => (await sharedAs(`${photo}/${name}`)).uid));
        assertEquals(owners, [3300, 3300, 3300, owner.uid]);
      });

      await t.step('a file its owner has closed since stays closed, whatever the album has been shared as, and is told of', async () => {
        const folder = `${BATCH}/shore`;
        await asAnna.shouldSucceed(`mkdir ${folder}`);
        const theirs = `${folder}/theirs.jpg`;
        await vfs.createTree(ADMIN_ACCESS, folder, [{ type: 'file', name: 'theirs.jpg', props: { uid: 3300, gid: 1002, mode: 0o777 }, attrs: { mimetype: 'image/jpeg' } }]);
        const entry = await add([folder]);
        assertEquals((await sharedAs(`${album}/shore/theirs.jpg`)).mode, 0o755);
        await cmd.shouldSucceed(`user-passwd archive --new-password secret2 && runas archive 'access-set ${album}/shore/theirs.jpg -b --mode=0700'`);
        const closed = await sharedAs(`${album}/shore/theirs.jpg`);
        await asAnna.shouldSucceed(`access-set ${album} -b --mode=0700 --no-recursive && access-set ${album} --mode=0755 -m g:users:rx --no-recursive`);
        assertEquals((await undo(entry)).failed.map((failure) => failure.files), [[`${theirs} (sharing)`]]);
        assertEquals(await sharedAs(theirs), closed);
        await asAnna.shouldFail(`cat ${theirs}`);
      });

      await t.step('a copy left in staging keeps the sharing it was given, and gets its finding back', async () => {
        const twins = await stagePhotos(vfs, BATCH, 'twin', 2, owner);
        const finding = (path: string) => ({ duplicate: { checksum: 'c0ffee', copies: [path], checkedAt: '2019-06-14T00:00:00Z' } });
        await vfs.update(ADMIN_ACCESS, twins[0], { attrs: finding(twins[1]) });
        await vfs.update(ADMIN_ACCESS, twins[1], { attrs: finding(twins[0]) });
        const entry = await add([twins[0]]);
        await asAnna.shouldSucceed(`access-set ${twins[1]} --reference ${album}`);
        const given = await sharedAs(twins[1]);
        assertEquals((await undo(entry)).failed, []);
        assertEquals(await sharedAs(twins[1]), given);
      });

      await t.step('an undo that cannot put a file back says which folder is gone, and is run again once it is there', async () => {
        const folder = `${BATCH}/brook`;
        await asAnna.shouldSucceed(`mkdir ${folder}`);
        const [photo] = await stagePhotos(vfs, folder, 'brook', 1, owner);
        const [other] = await stagePhotos(vfs, BATCH, 'rill', 1, owner);
        const entry = await add([photo, other]);
        await asAnna.shouldSucceed(`rmdir ${folder}`);
        assertStringIncludes((await anna.exec(`staging undo ${entry}`)).error ?? '', `${folder}, which its files came from, is not there any more`);
        assertEquals([await isUndone(vfs, entry), await vfs.exists(ADMIN_ACCESS, other)], [false, false]);
        await asAnna.shouldSucceed(`mkdir ${folder}`);
        assertEquals((await undo(entry)).failed, []);
        assertEquals([await vfs.exists(ADMIN_ACCESS, photo), await vfs.exists(ADMIN_ACCESS, other), await isUndone(vfs, entry)], [true, true, true]);
      });

      await t.step('a function of theirs named as a command it uses waits for no lock it holds, and the share links go', async () => {
        const [photo] = await stagePhotos(vfs, BATCH, 'reef-top', 1, owner);
        await makeGroup(vfs, `${GROUPS}/2019-08-02`, 'Reef', [photo], owner);
        const promote = async () => await anna.execJson<StagingPromoteResult>('staging promote 2019-08-02 --access private');
        const first = await promote();
        await asAnna.shouldSucceed(`share-link create ${first.album!.path}`);
        assertEquals((await undo(first.journal!)).failed, []);
        assertEquals(await anna.execJson<unknown[]>('share-link list'), []);
        const { album: made, journal } = await promote();
        await asAnna.shouldSucceed(`share-link create ${made!.path}`);
        const organize = (name: string) => `${name}() { staging organize >/dev/null; }`;
        await asAnna.shouldSucceed(`${['share-link', 'album-span', 'album', 'access-set'].map(organize).join('; ')}; staging undo ${journal}`);
        assertEquals(await vfs.exists(ADMIN_ACCESS, photo), true);
        await asAnna.shouldSucceed('unset -f share-link album-span album access-set');
      });

      await t.step('nor is what a function of theirs moves under a photo while it is filed', async () => {
        const cove = `${ALBUMS_ROOT}/Cove`;
        await cmd.shouldSucceed(`mkdir ${cove} && chown archive ${cove} && chmod 0777 ${cove}`);
        const [photo] = await stagePhotos(vfs, BATCH, 'inlet', 1, owner);
        await asAnna.shouldSucceed(`chmod 0700 ${photo}`);
        const filed = `${album}/inlet-0.jpg`;
        const moving = `until [ -e ${cove}/shown ]; do sleep 0.05; done; mv ${cove} ${photo}/sub`;
        const adding = entryOf(() => anna.exec(`access-set() { [ -e ${cove} ] && { ${moving}; }; command access-set "$@"; }; album add ${album} ${photo}`));
        const isFiling = async () =>
          (await vfs.children<{ stagingJournal: { state: string } }>(ADMIN_ACCESS, `${STAGING}/journal`)).some(({ node }) => node.attrs.stagingJournal.state === 'planned');
        while (!(await isFiling())) await new Promise((resolve) => setTimeout(resolve, 10));
        await new Promise((resolve) => setTimeout(resolve, 50));
        await vfs.createTree(ADMIN_ACCESS, cove, [{ type: 'file', name: 'shown', props: { uid: 3300, gid: 1002, mode: 0o644 } }]);
        const entry = (await adding)!;
        await asAnna.shouldSucceed('unset -f access-set');
        assertEquals(await vfs.exists(ADMIN_ACCESS, `${filed}/sub/shown`), true);
        await undo(entry);
        assertEquals((await sharedAs(`${photo}/sub/shown`)).uid, 3300);
      });

      await t.step('a photo brought back by hand and put in a group of their own making stays in it', async () => {
        const [photo, other] = await stagePhotos(vfs, BATCH, 'glade', 2, owner);
        await makeGroup(vfs, `${GROUPS}/2019-08-03`, 'Glade', [photo, other], owner);
        const entry = await add([photo]);
        await asAnna.shouldSucceed(`mv ${album}/glade-0.jpg ${photo}`);
        await makeGroup(vfs, `${GROUPS}/2019-08-04`, 'Mine', [photo], owner);
        await undo(entry);
        assertEquals([await readMembers(vfs, `${GROUPS}/2019-08-04`), await readMembers(vfs, `${GROUPS}/2019-08-03`)], [[photo], [other]]);
      });

      await t.step('an album in a series leaves it whole, when the undo was cut off too', async () => {
        const [photo] = await stagePhotos(vfs, BATCH, 'tarn', 1, owner);
        const tarn = `${ALBUMS_ROOT}/Tarn`;
        for (let after = 1;; after++) {
          const entry = (await anna.execJson<AlbumAddResult>(`album add --create ${tarn} ${photo}`)).journal![0];
          await cmd.shouldSucceed(`album set ${album} next ${tarn}`);
          const writes = await stoppedAfter(vfs, after, () => undo(entry));
          if (!(await isUndone(vfs, entry))) assertEquals((await undo(entry)).failed, [], `stopped after ${after}`);
          const left = [await vfs.exists(ADMIN_ACCESS, tarn), await vfs.exists(ADMIN_ACCESS, `${album}/next`, { follow: false })];
          assertEquals(left, [false, false], `stopped after ${after}`);
          if (writes < after) break;
        }
      });

      await t.step('an entry made under another name of the account is refused, and says so', async () => {
        const [photo] = await stagePhotos(vfs, BATCH, 'name', 1, owner);
        const entry = await add([photo]);
        const renamed = `${entry.slice(0, -1)}${entry.endsWith('0') ? '1' : '0'}`;
        await cmd.shouldSucceed(`mv ${STAGING}/journal/${entry} ${STAGING}/journal/${renamed}`);
        assertStringIncludes((await anna.exec(`staging undo ${renamed}`)).error ?? '', 'before this one was renamed');
        await cmd.shouldSucceed(`rm ${STAGING}/journal/${renamed}`);
      });

      await t.step('photos the organizer grouped between an undo that was cut off and the next are in their own group alone', async () => {
        const members = (await readMembers(vfs, lakes)).toSorted();
        const holders = async () => {
          const holding: string[] = [];
          for (const { name } of await listing(vfs, GROUPS)) if ((await readMembers(vfs, `${GROUPS}/${name}`)).some((member) => member === lake[0])) holding.push(name);
          return holding;
        };
        for (let after = 1;; after++) {
          const entry = (await entryOf(() => anna.execJson<StagingPromoteResult>(`staging promote ${lakes}`)))!;
          const made = await stoppedAfter(vfs, after, () => undo(entry));
          // As the organizer does with photos back in staging and in no group.
          const isAlone = await vfs.exists(ADMIN_ACCESS, lake[0]) && (await holders()).length === 0;
          if (isAlone) await makeGroup(vfs, `${GROUPS}/2019-06-14${await vfs.exists(ADMIN_ACCESS, lakes) ? '-2' : ''}`, 'Lake again', lake.slice(0, 2), owner);
          if (!(await isUndone(vfs, entry))) assertEquals((await undo(entry)).failed, [], `stopped after ${after}`);
          assertEquals([await holders(), (await readMembers(vfs, lakes)).toSorted()], [['2019-06-14'], members], `stopped after ${after}`);
          if (made < after) break;
        }
      });
    }),
);
