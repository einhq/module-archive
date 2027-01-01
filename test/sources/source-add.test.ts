/**
 * source-add and source-rm: a file kept as a source of a person is moved to
 * /archive/sources/documents once and linked from their sources/; the same bytes for another person
 * link the kept file, as does another person's link to it, which stays with all that lies under the
 * file; taking it away removes the link, and the file when its adder took the last
 * link away, those in a folder they cannot reach and those in a trash counted; a citation naming a
 * kept file shows it on the timeline; a member may change only the people they may write.
 */

import { assertEquals, assertRejects } from '@std/assert';
import { ADMIN_ACCESS, createTestContext, type ShellClient, testCommands } from '@ein/testing';
import type { TrashPutResult } from '@ein/api';
import { DOCUMENT_SOURCES, PEOPLE_ROOT } from '@archive/paths';
import type { PersonTimeline } from '@archive/people/api';
import type { SourceAddAnswer, SourceFile, SourceRemoveAnswer } from '@archive/sources/api';

const testCtx = createTestContext({ modules: ['archive'] });
let client: ShellClient;

const PARISH = `0 HEAD
0 @I1@ INDI
1 NAME Ruby /Wrenfield/
1 BIRT
2 DATE 12 JUN 1962
2 SOUR @S2@
1 CHR
2 DATE 4 JUL 1962
2 PLAC Saint Ann's
2 SOUR @S1@
0 @S1@ SOUR
1 TITL Saint Ann's register, scan baptism-1962.pdf
0 @S2@ SOUR
1 TITL Hospital book, image 04_117.jpg
0 TRLR
`;

Deno.test({
  name: 'source-add and source-rm',
  sanitizeResources: false,
  sanitizeOps: false,
}, async (t) => {
  const ctx = await testCtx.setup();
  client = await testCtx.server.createShellClient();
  const cmd = testCommands(client);
  const put = async (path: string, text: string) => {
    await cmd.shouldSucceed(`mkfile ${path}`);
    const fh = await ctx.vfs.open(ADMIN_ACCESS, path, { mode: 'w' });
    try {
      await fh.write(new TextEncoder().encode(text));
    } finally {
      await fh.close();
    }
  };
  const sources = (slug: string) => client.execJson<SourceFile[]>(`source-list ${PEOPLE_ROOT}/${slug}`);

  try {
    await cmd.shouldSucceed(`person-create ${PEOPLE_ROOT}/ruby --name 'Ruby Wrenfield'`);
    await cmd.shouldSucceed(`person-create ${PEOPLE_ROOT}/harold --name 'Harold Wrenfield'`);
    await cmd.shouldSucceed('mkdir -p /tmp/sources');

    await t.step('a file is moved to the documents and linked from the person', async () => {
      await put('/tmp/sources/upload-1', 'baptism of Ruby, Saint Ann, 1962');
      const added = await client.execJson<SourceAddAnswer>(`source-add ${PEOPLE_ROOT}/ruby /tmp/sources/upload-1 --name baptism-1962.pdf`);
      assertEquals([added.path, added.link, added.reused], [`${DOCUMENT_SOURCES}/baptism-1962.pdf`, `${PEOPLE_ROOT}/ruby/sources/baptism-1962.pdf`, false]);
      assertEquals(await ctx.vfs.exists(ADMIN_ACCESS, '/tmp/sources/upload-1'), false);
      assertEquals((await sources('ruby')).map((s) => [s.name, s.path]), [['baptism-1962.pdf', `${DOCUMENT_SOURCES}/baptism-1962.pdf`]]);
    });

    await t.step('the same bytes for someone else link the file kept already', async () => {
      await put('/tmp/sources/upload-2', 'baptism of Ruby, Saint Ann, 1962');
      const added = await client.execJson<SourceAddAnswer>(`source-add ${PEOPLE_ROOT}/harold /tmp/sources/upload-2 --name copy.pdf`);
      assertEquals([added.path, added.reused], [`${DOCUMENT_SOURCES}/baptism-1962.pdf`, true]);
      assertEquals((await ctx.vfs.children(ADMIN_ACCESS, DOCUMENT_SOURCES)).map((e) => e.name), ['baptism-1962.pdf']);
    });

    await t.step("another person's link to a kept file links that file, and takes nothing away", async () => {
      await put('/tmp/sources/two.txt', 'two');
      const { path: kept, link } = await client.execJson<SourceAddAnswer>(`source-add ${PEOPLE_ROOT}/ruby /tmp/sources/two.txt`);
      await cmd.shouldSucceed(`mkdir -p ${kept}/metadata && ln -s ${DOCUMENT_SOURCES} /tmp/sources/linked`);
      const intact = async () => {
        assertEquals(await ctx.vfs.exists(ADMIN_ACCESS, `${kept}/metadata`), true);
        assertEquals((await sources('ruby')).map((s) => [s.path, s.missing]), [[`${DOCUMENT_SOURCES}/baptism-1962.pdf`, undefined], [kept, undefined]]);
      };

      // By her link, and by a path through a linked folder.
      for (const from of [link, '/tmp/sources/linked/two.txt']) {
        const added = await client.execJson<SourceAddAnswer>(`source-add ${PEOPLE_ROOT}/harold ${from}`);
        assertEquals(added, { ok: true, path: kept, link: `${PEOPLE_ROOT}/harold/sources/two.txt`, reused: true });
        await intact();
      }

      await cmd.shouldSucceed(`source-rm ${PEOPLE_ROOT}/harold two.txt && source-rm ${PEOPLE_ROOT}/ruby two.txt`);
      assertEquals(await ctx.vfs.exists(ADMIN_ACCESS, kept), false);
    });

    await t.step('a link to a file kept elsewhere is copied, the link and the file left', async () => {
      await put('/tmp/sources/three.txt', 'three');
      await cmd.shouldSucceed('mkdir /tmp/sources/three.txt/metadata && chmod 600 /tmp/sources/three.txt && ln -s /tmp/sources/three.txt /tmp/sources/link.txt');
      const kept = `${DOCUMENT_SOURCES}/link.txt`;
      // Not held yet, then held already.
      for (const reused of [false, true]) {
        const added = await client.execJson<SourceAddAnswer>(`source-add ${PEOPLE_ROOT}/harold /tmp/sources/link.txt`);
        assertEquals([added.path, added.reused], [kept, reused]);
        const copy = await ctx.vfs.get(ADMIN_ACCESS, kept, { readlink: true });
        assertEquals([copy.type, copy.props.mode & 0o777], ['file', 0o600]);
        assertEquals((await ctx.vfs.get(ADMIN_ACCESS, '/tmp/sources/link.txt', { readlink: true })).props.softlink, '/tmp/sources/three.txt');
        assertEquals(await ctx.vfs.exists(ADMIN_ACCESS, '/tmp/sources/three.txt/metadata'), true);
      }
      await cmd.shouldSucceed(`source-rm ${PEOPLE_ROOT}/harold link.txt`);
    });

    await t.step('a citation naming a kept file opens it from the timeline', async () => {
      await put('/tmp/sources/parish.ged', PARISH);
      await cmd.shouldSucceed(`gedcom-import /tmp/sources/parish.ged --match @I1@=ruby`);
      const timeline = await client.execJson<PersonTimeline>(`person-timeline ${PEOPLE_ROOT}/ruby`);
      const christening = timeline.entries.find((e) => e.title === 'Christening');
      assertEquals(christening?.citations, [{ title: "Saint Ann's register, scan baptism-1962.pdf", file: `${DOCUMENT_SOURCES}/baptism-1962.pdf` }]);
      // Her link to the GEDCOM file, given to someone else, links that file and makes no copy.
      const gedcom = (await sources('ruby')).find((s) => s.name === 'parish.ged')!.path;
      const shared = await client.execJson<SourceAddAnswer>(`source-add ${PEOPLE_ROOT}/harold ${PEOPLE_ROOT}/ruby/sources/parish.ged`);
      assertEquals([shared.path, shared.reused], [gedcom, true]);
      assertEquals(await ctx.vfs.exists(ADMIN_ACCESS, `${DOCUMENT_SOURCES}/parish.ged`), false);
      await cmd.shouldSucceed(`source-rm ${PEOPLE_ROOT}/harold parish.ged`);
      assertEquals(await ctx.vfs.exists(ADMIN_ACCESS, gedcom), true);

      // A file whose name the cited one begins is named too; one that only shares a prefix is not.
      await put('/tmp/sources/upload-3', 'birth of Ruby');
      await cmd.shouldSucceed(`source-add ${PEOPLE_ROOT}/ruby /tmp/sources/upload-3 --name '04_117 Ruby Wrenfield.jpg'`);
      await put('/tmp/sources/upload-4', 'something else');
      await cmd.shouldSucceed(`source-add ${PEOPLE_ROOT}/ruby /tmp/sources/upload-4 --name 04_1170.jpg`);
      const again = await client.execJson<PersonTimeline>(`person-timeline ${PEOPLE_ROOT}/ruby`);
      assertEquals(again.entries.find((e) => e.kind === 'birth')?.citations, [{
        title: 'Hospital book, image 04_117.jpg',
        file: `${DOCUMENT_SOURCES}/04_117 Ruby Wrenfield.jpg`,
      }]);
      await cmd.shouldSucceed(`source-rm ${PEOPLE_ROOT}/ruby '04_117 Ruby Wrenfield.jpg' && source-rm ${PEOPLE_ROOT}/ruby 04_1170.jpg`);
    });

    await t.step('taking it away keeps the file while another person links it, and removes it with the last link', async () => {
      const first = await client.execJson<SourceRemoveAnswer>(`source-rm ${PEOPLE_ROOT}/ruby baptism-1962.pdf`);
      assertEquals([first.link, first.removed], [`${PEOPLE_ROOT}/ruby/sources/baptism-1962.pdf`, undefined]);
      assertEquals(await ctx.vfs.exists(ADMIN_ACCESS, `${DOCUMENT_SOURCES}/baptism-1962.pdf`), true);
      // The GEDCOM file Ruby was imported from stays hers.
      assertEquals((await sources('ruby')).map((s) => s.name), ['parish.ged']);

      const last = await client.execJson<SourceRemoveAnswer>(`source-rm ${PEOPLE_ROOT}/harold ${DOCUMENT_SOURCES}/baptism-1962.pdf`);
      assertEquals(last.removed, `${DOCUMENT_SOURCES}/baptism-1962.pdf`);
      assertEquals(await ctx.vfs.exists(ADMIN_ACCESS, `${DOCUMENT_SOURCES}/baptism-1962.pdf`), false);
      await assertRejects(() => client.execJson(`source-rm ${PEOPLE_ROOT}/harold baptism-1962.pdf`));
    });

    await t.step('a member may not add a source to a person they may not change', async () => {
      await cmd.shouldSucceed('user-create cleo --uid 3410 && user-passwd cleo --new-password cleo-pass');
      await cmd.shouldSucceed(`chmod 755 ${PEOPLE_ROOT}/ruby`);
      const cleo = await testCtx.server.createShellClient({ username: 'cleo', password: 'cleo-pass' });
      await testCommands(cleo).shouldSucceed('mkdir -p /tmp/cleo && echo hello > /tmp/cleo/note.txt');
      await assertRejects(() => cleo.execJson(`source-add ${PEOPLE_ROOT}/ruby /tmp/cleo/note.txt`));
      await cleo.close?.();
      assertEquals((await sources('ruby')).map((s) => s.name), ['parish.ged']);
    });

    await t.step('a link in a folder the caller cannot reach keeps the file', async () => {
      const cleo = await testCtx.server.createShellClient({ username: 'cleo', password: 'cleo-pass' });
      const kept = `${DOCUMENT_SOURCES}/letter.txt`;
      await cmd.shouldSucceed(`mkdir -p ${DOCUMENT_SOURCES} && chmod 777 ${DOCUMENT_SOURCES} && chmod 777 ${PEOPLE_ROOT}/ruby ${PEOPLE_ROOT}/ruby/sources`);
      await testCommands(cleo).shouldSucceed('echo letter > /tmp/cleo/letter.txt');
      await cleo.execJson<SourceAddAnswer>(`source-add ${PEOPLE_ROOT}/ruby /tmp/cleo/letter.txt`);
      await cmd.shouldSucceed(`mkdir -p /tmp/closed/inner && ln -s ${kept} /tmp/closed/inner/letter.txt && chmod 700 /tmp/closed`);

      const first = await cleo.execJson<SourceRemoveAnswer>(`source-rm ${PEOPLE_ROOT}/ruby letter.txt`);
      assertEquals(first, { ok: true, link: `${PEOPLE_ROOT}/ruby/sources/letter.txt` });
      assertEquals(await ctx.vfs.exists(ADMIN_ACCESS, kept), true);

      // With that link gone as well, it is removed with the last one.
      await cmd.shouldSucceed('rm /tmp/closed/inner/letter.txt');
      await testCommands(cleo).shouldSucceed('echo letter > /tmp/cleo/letter.txt');
      await cleo.execJson<SourceAddAnswer>(`source-add ${PEOPLE_ROOT}/ruby /tmp/cleo/letter.txt`);
      assertEquals((await cleo.execJson<SourceRemoveAnswer>(`source-rm ${PEOPLE_ROOT}/ruby letter.txt`)).removed, kept);
      assertEquals(await ctx.vfs.exists(ADMIN_ACCESS, kept), false);
      await cleo.close?.();
    });

    await t.step("a link in anyone's trash keeps the file, so what is restored still opens it", async () => {
      const cleo = await testCtx.server.createShellClient({ username: 'cleo', password: 'cleo-pass' });
      const kept = `${DOCUMENT_SOURCES}/diary.txt`;
      await testCommands(cleo).shouldSucceed('echo diary > /tmp/cleo/diary.txt');
      await cleo.execJson<SourceAddAnswer>(`source-add ${PEOPLE_ROOT}/ruby /tmp/cleo/diary.txt`);
      await cmd.shouldSucceed(`source-add ${PEOPLE_ROOT}/harold ${kept}`);
      const { entries: [entry] } = await client.execJson<TrashPutResult>(`trash put ${PEOPLE_ROOT}/harold`);

      const first = await cleo.execJson<SourceRemoveAnswer>(`source-rm ${PEOPLE_ROOT}/ruby diary.txt`);
      assertEquals(first, { ok: true, link: `${PEOPLE_ROOT}/ruby/sources/diary.txt` });
      await cmd.shouldSucceed(`trash restore ${entry.id}`);
      assertEquals((await sources('harold')).map((s) => [s.path, s.missing]), [[kept, undefined]]);

      // So does a relative one, which says nothing of the file from where it lies in the trash.
      await cmd.shouldSucceed(`rm ${PEOPLE_ROOT}/harold/sources/diary.txt && ln -s ../../../sources/documents/diary.txt ${PEOPLE_ROOT}/harold/sources/diary.txt`);
      const { entries: [relative] } = await client.execJson<TrashPutResult>(`trash put ${PEOPLE_ROOT}/harold`);
      await cleo.execJson<SourceAddAnswer>(`source-add ${PEOPLE_ROOT}/ruby ${kept}`);
      assertEquals((await cleo.execJson<SourceRemoveAnswer>(`source-rm ${PEOPLE_ROOT}/ruby diary.txt`)).removed, undefined);
      await cmd.shouldSucceed(`trash restore ${relative.id}`);
      assertEquals(await ctx.vfs.exists(ADMIN_ACCESS, `${PEOPLE_ROOT}/harold/sources/diary.txt`), true);

      // With the trashed link emptied out, the file goes with the last one.
      await cleo.execJson<SourceAddAnswer>(`source-add ${PEOPLE_ROOT}/ruby ${kept}`);
      const { entries: [again] } = await client.execJson<TrashPutResult>(`trash put ${PEOPLE_ROOT}/harold`);
      await cmd.shouldSucceed(`trash empty ${again.id}`);
      assertEquals((await cleo.execJson<SourceRemoveAnswer>(`source-rm ${PEOPLE_ROOT}/ruby diary.txt`)).removed, kept);
      assertEquals(await ctx.vfs.exists(ADMIN_ACCESS, kept), false);
      await cleo.close?.();
    });
  } finally {
    await testCtx.teardown();
  }
});
