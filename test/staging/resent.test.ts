/**
 * What a phone sends again (`staging resent`): a photo EiN has, in the library or in staging, and one discarded
 * since it was sent are taken away as the phone's owner, each round undoable; what an undo brings back stays, as
 * do a photo never sent, one that has just arrived, and everything in a category that keeps. And
 * `phone-category-repair`, which sets up the categories phones sent to before.
 *
 * The photos are invented: files with a checksum, read by `staging-hold` as the pipeline has them read.
 */
import { ALBUMS_ROOT } from '@archive/paths';
import type { PhoneCategoryRepairAnswer, StagingCategoryAnswer, StagingDiscardResult, StagingJournalPage, StagingResentAnswer, StagingUndoResult } from '@archive/staging/api';
import type { AppPassword, PhoneUploads } from '@ein/api';
import { ADMIN_ACCESS } from '@ein/testing';
import { assertEquals } from '@std/assert';
import { type Library, withLibrary } from './trail-fixture.ts';

/** An invented checksum per name. */
const hash = (name: string) => [...name].map((char) => char.charCodeAt(0).toString(16)).join('').padEnd(64, '0');

const phone = ({ vfs, admin, cmd, owner }: Library) => {
  const there = (path: string) => vfs.exists(ADMIN_ACCESS, path);
  /** A photo of `what` that the phone sent to `path`, read as it arrived. */
  const send = async (path: string, what: string): Promise<string> => {
    const slash = path.lastIndexOf('/');
    await vfs.createTree(ADMIN_ACCESS, path.slice(0, slash), [{
      type: 'file',
      name: path.slice(slash + 1),
      props: { ...owner, mode: 0o640 },
      attrs: { mimetype: 'image/jpeg', size: 100, sha256: hash(what) },
    }]);
    await cmd.shouldSucceed(`staging-hold '${path}'`);
    return path;
  };
  const round = (args = '--all') => admin.execJson<StagingResentAnswer>(`staging resent ${args}`);
  return { there, send, round };
};

Deno.test({ name: 'a phone that sends everything again', sanitizeResources: false, sanitizeOps: false }, (t) =>
  withLibrary(async (library) => {
    const { vfs, anna, asAnna, cmd } = library;
    const { there, send, round } = phone(library);
    const { path: folder } = await anna.execJson<PhoneUploads>("phone-uploads 'Pixel 9'");
    await asAnna.shouldSucceed(`mkdir -p ${folder}/2026/12`);
    const at = (name: string) => `${folder}/2026/12/${name}.jpg`;
    const gone = [at('filed'), at('discarded'), at('waits-2')];
    let journal: string[] = [];

    await t.step('what it sends the first time stays', async () => {
      for (const name of ['filed', 'discarded', 'waits']) await send(at(name), name);
      assertEquals((await round()).results, []);
      await asAnna.shouldSucceed(`album add --create ${ALBUMS_ROOT}/Lake ${at('filed')}`);
      await asAnna.shouldSucceed(`staging discard ${at('discarded')} && trash empty`);
      assertEquals([await there(at('filed')), await there(at('discarded')), await there(at('waits'))], [false, false, true]);
    });

    await t.step('photos EiN has and a photo discarded before go to her trash, and a new one stays', async () => {
      await send(at('filed'), 'filed');
      await send(at('discarded'), 'discarded');
      await send(at('waits-2'), 'waits');
      await send(at('new'), 'new');
      const { ok, results } = await round();
      assertEquals([ok, results.map(({ journal: _, ...rest }) => rest)], [true, [{ user: 'anna', category: 'pixel-9', copies: 2, sentBefore: 1 }]]);
      journal = results[0].journal;
      for (const path of gone) assertEquals(await there(path), false, path);
      for (const path of [at('waits'), at('new')]) assertEquals(await there(path), true, path);
      const { entries } = await anna.execJson<StagingJournalPage>('staging journal pixel-9 --limit 2');
      assertEquals(entries.map((entry) => entry.summary).sort(), ['1 photo sent again removed, discarded or deleted before', '2 photos removed, already in EiN']);
    });

    await t.step('undone, they are back and stay', async () => {
      const undone = await anna.execJson<StagingUndoResult>(`staging undo ${journal.join(' ')}`);
      assertEquals([undone.restoredFiles, undone.failed], [3, []]);
      // Read again as a file that came back is, and looked at again.
      for (const path of gone) await cmd.shouldSucceed(`staging-hold ${path}`);
      assertEquals((await round()).results, []);
      for (const path of gone) assertEquals(await there(path), true, path);
    });

    await t.step('a photo that has just arrived is left for the app to look at', async () => {
      await send(at('filed-3'), 'filed');
      assertEquals((await round('--all --idle-minutes 10')).results, []);
      assertEquals((await round()).results[0].copies, 1);
    });

    await t.step('a phone let in under another name is known by what the account was sent', async () => {
      const { path: other } = await anna.execJson<PhoneUploads>("phone-uploads 'New phone'");
      await asAnna.shouldSucceed(`staging discard ${at('new')}`);
      await send(`${other}/new.jpg`, 'new');
      assertEquals((await round()).results.map(({ category, sentBefore }) => [category, sentBefore]), [['new-phone', 1]]);
    });

    await t.step('a marked photo she discarded herself and took back stays, also with its folder', async () => {
      await asAnna.shouldSucceed(`mkdir -p ${folder}/2027`);
      const back = [await send(at('new-2'), 'new'), await send(`${folder}/2027/new.jpg`, 'discarded')];
      for (const what of [back[0], `${folder}/2027`]) {
        const { journal } = await anna.execJson<StagingDiscardResult>(`staging discard ${what}`);
        assertEquals((await anna.execJson<StagingUndoResult>(`staging undo ${journal}`)).failed, []);
      }
      assertEquals((await round()).results, []);
      for (const path of back) assertEquals(await there(path), true, path);
    });

    await t.step('new bytes written over a marked photo are no photo sent before', async () => {
      await send(at('edited'), 'scrapped');
      await asAnna.shouldSucceed(`staging discard ${at('edited')}`);
      await send(at('edited'), 'scrapped');
      await vfs.update(ADMIN_ACCESS, at('edited'), { attrs: { sha256: hash('edited') } });
      assertEquals((await round()).results, []);
      await cmd.shouldSucceed(`staging-hold ${at('edited')}`);
      assertEquals((await round()).results, []);
      assertEquals(await there(at('edited')), true);
    });

    await t.step("a photo that is someone else's is left, and holds up no other", async () => {
      const [locked, free] = [await send(at('locked'), 'scrapped'), await send(at('free'), 'discarded-2')];
      await vfs.update(ADMIN_ACCESS, locked, { props: { uid: 0, gid: 0, mode: 0o644 } });
      await asAnna.shouldSucceed(`staging discard ${free}`);
      await send(free, 'discarded-2');
      assertEquals((await round()).results.map(({ sentBefore, journal }) => [sentBefore, journal.length]), [[1, 1]]);
      assertEquals((await round()).results, []);
      assertEquals([await there(locked), await there(free)], [true, false]);
    });

    await t.step('a photo from before the category took any away is not one sent again, when it is read again', async () => {
      const { path: scans } = (await anna.execJson<StagingCategoryAnswer>('staging category scans --create')).category!;
      const old = await send(`${scans}/old.jpg`, 'old');
      await asAnna.shouldSucceed('staging category scans --resent remove');
      await send(`${scans}/old-2.jpg`, 'old');
      assertEquals((await round()).results[0].copies, 1);
      await cmd.shouldSucceed(`staging-hold ${old}`);
      assertEquals((await round()).results, []);
      assertEquals(await there(old), true);
    });

    await t.step('a category said to keep keeps, also when its phone is let in again', async () => {
      assertEquals((await anna.execJson<StagingCategoryAnswer>('staging category pixel-9 --resent keep')).changed, ['resent']);
      await anna.execJson<PhoneUploads>("phone-uploads 'Pixel 9'");
      await send(at('filed-4'), 'filed');
      assertEquals((await round()).results, []);
      assertEquals(await there(at('filed-4')), true);
      assertEquals((await anna.execJson<StagingCategoryAnswer>("staging category pixel-9 --label 'My phone'")).category?.settings, { label: 'My phone', resent: 'keep' });
    });
  }));

Deno.test({ name: 'phone-category-repair', sanitizeResources: false, sanitizeOps: false }, (t) =>
  withLibrary(async (library) => {
    const { vfs, admin, anna, asAnna } = library;
    const { there, send, round } = phone(library);
    const folder = '/home/anna/staging/files/pixel-9';
    const repair = (args = '') => admin.execJson<PhoneCategoryRepairAnswer>(`phone-category-repair ${args}`);
    const settings = async (name: string) => (await anna.execJson<StagingCategoryAnswer>(`staging category ${name}`)).category?.settings;
    await asAnna.shouldSucceed("staging category pixel-9 --create --label 'Pixel 9' && staging category scans --create");
    const { id } = await anna.execJson<AppPassword>("app-password --new 'Pixel 9'");
    await vfs.update(ADMIN_ACCESS, `/etc/users/anna/.apps/${id}`, { attrs: { uploads: { path: folder, label: 'Pixel 9', names: ['InstantUpload'] } } });
    await send(`${folder}/waits.jpg`, 'waits');
    await send(`${folder}/discarded.jpg`, 'discarded');
    await asAnna.shouldSucceed(`mkdir -p ${folder}/2026`);
    await send(`${folder}/2026/whole.jpg`, 'whole');
    await asAnna.shouldSucceed(`staging discard ${folder}/discarded.jpg ${folder}/2026 && trash empty`);

    await t.step('it says what it would do, and writes with --apply, once', async () => {
      assertEquals(await repair(), { changed: 1, photos: 3, failed: 0, complete: true, applied: false });
      assertEquals(await settings('pixel-9'), { label: 'Pixel 9' });
      assertEquals(await repair('--apply'), { changed: 1, photos: 3, failed: 0, complete: true, applied: true });
      assertEquals([await settings('pixel-9'), await settings('scans')], [{ label: 'Pixel 9', resent: 'remove' }, { label: 'scans' }]);
      assertEquals((await repair('--apply')).changed, 0);
    });

    await t.step('what the phone sent before is then known', async () => {
      await send(`${folder}/discarded.jpg`, 'discarded');
      await send(`${folder}/whole.jpg`, 'whole');
      assertEquals((await round()).results.map(({ copies, sentBefore }) => [copies, sentBefore]), [[0, 2]]);
      assertEquals([await there(`${folder}/waits.jpg`), await there(`${folder}/discarded.jpg`)], [true, false]);
    });
  }));
