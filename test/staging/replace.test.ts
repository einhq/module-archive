/**
 * `staging replace`: a staged file takes the place of a library photo. What a person said of that is said of it, and all that led to
 * that leads to it. An undo puts both back as they were, with what has been made of it since. What cannot be done is refused before
 * anything changes.
 */
import { ALBUMS_ROOT, CAMERAS_ROOT, PEOPLE_ROOT } from '@archive/paths';
import { MEDIA_STACKS_ATTR, parseAlbumMediaStacks } from '@archive/media/media-stacks';
import type { StagingJournalPage, StagingReplaceResult, StagingUndoResult } from '@archive/staging/api';
import { EVENTS_NODE_PATH } from '@ein/paths';
import type { CommentEntry, ShareLinkCreated, TrashEntry } from '@ein/api';
import { isHiddenMode } from '@ein/client';
import { ADMIN_ACCESS } from '@ein/testing';
import { assertEquals, assertStringIncludes } from '@std/assert';
import { stagePhotos } from './decisions-fixture.ts';
import { BEST, COTTAGE, OTHER, PLACED, type Shelf, SMALL, STAGED, tree, withShelf } from './replace-fixture.ts';
import { BATCH, GROUPS, isUndone } from './trail-fixture.ts';

const replaceLine = (photo = SMALL, file = STAGED) => `staging replace ${photo} ${file}`;
const replaced = (by: Shelf['anna'], photo = SMALL, file = STAGED) => by.execJson<StagingReplaceResult>(replaceLine(photo, file));

Deno.test({ name: 'staging replace', sanitizeResources: false, sanitizeOps: false }, (t) =>
  withShelf(async (shelf) => {
    const { vfs, admin, anna, cmd, asAnna, world, undo, opened, starsOf } = shelf;
    const attrsOf = async (path: string) => (await vfs.get<Record<string, unknown>>(ADMIN_ACCESS, path)).attrs;
    const idOf = async (path: string) => (await vfs.get(ADMIN_ACCESS, path)).id;
    const leadsTo = async (link: string) => (await vfs.get(ADMIN_ACCESS, link, { follow: false })).props.softlink;
    const start = await world();

    await t.step('a dry run says where the file would be and what it would be told, and changes nothing', async () => {
      assertEquals(await anna.execJson<StagingReplaceResult>(`${replaceLine()} --dry-run`), {
        ok: true,
        dryRun: true,
        path: PLACED,
        replaced: SMALL,
        filled: ['description', 'time', 'place', 'labels', 'photographer', 'faces', 'comments'],
        journal: null,
        batch: null,
      });
      assertEquals(await world(), start);
    });

    await t.step('the file is told what was said of the photo, and all that led to that leads to it', async () => {
      const [photo, file, other] = [await idOf(SMALL), await idOf(STAGED), await idOf(OTHER)];
      const made = await replaced(anna);
      assertEquals([made.path, made.replaced, await idOf(PLACED), await vfs.exists(ADMIN_ACCESS, SMALL)], [PLACED, SMALL, file, false]);
      const { description, whenManual, takenAtNote, labels } = await attrsOf(PLACED);
      assertEquals([description, whenManual, takenAtNote, labels], ['Dusk over the bay', '2019-06-15', 'the clock was a day behind', ['bay', 'evening']]);
      assertEquals((await anna.execJson<CommentEntry[]>(`comment list ${PLACED}`)).map((each) => [each.body, each.author]), [['Taken from the jetty', 'berta']]);

      for (const link of [`${COTTAGE}/coverPhoto`, `${BEST}/coverPhoto`, `${BEST}/dusk-small.jpg`]) assertEquals(await leadsTo(link), PLACED);
      assertEquals([await opened(), await starsOf('anna'), await starsOf('berta')], [[PLACED, PLACED], [PLACED], [PLACED]]);
      assertEquals([await leadsTo(`${PEOPLE_ROOT}/vera/coverPhoto`), await leadsTo(`${PEOPLE_ROOT}/sven/coverPhoto`)], [
        `${PLACED}/regions/manual-0/image.avif`,
        `${OTHER}/regions/face-0/image.avif`,
      ]);
      const stacksOf = async (album: string) => parseAlbumMediaStacks((await attrsOf(album))[MEDIA_STACKS_ATTR])!;
      const [own, linked] = [await stacksOf(COTTAGE), await stacksOf(BEST)];
      assertEquals([own.groups.map((group) => [group.frontId, group.memberIds.toSorted()]), linked.excludedIds], [[[file, [other, file].sort()]], [file]]);
      assertEquals(JSON.stringify([own, linked]).includes(photo), false);

      const { entries: [entry] } = await anna.execJson<StagingJournalPage>('staging journal');
      assertEquals([entry.id, entry.action, entry.files, entry.summary], [made.journal, 'replace', 1, 'lake-0.jpg → Cottage, in place of dusk-small.jpg']);
      assertEquals((await anna.execJson<TrashEntry[]>('trash list')).map((each) => [each.id, each.count, each.label]), [[
        made.batch!,
        1,
        'dusk-small.jpg from Cottage: replaced',
      ]]);
      const facts = (await admin.execString(`cat ${EVENTS_NODE_PATH}`, { json: false })).split('\n').filter(Boolean).map((line) => JSON.parse(line));
      assertEquals(facts.map((fact) => [fact.type, fact.subject]), [['media.album.members-changed', BEST]]);

      const { failed, restoredFiles, restoredGroups } = await undo(made.journal!);
      assertEquals([failed, restoredFiles, restoredGroups], [[], 1, [`${GROUPS}/2019-06-14`]]);
      assertEquals(await world(), start);
    });

    await t.step('it is undone for her by an administrator, from her own trash', async () => {
      const { journal } = await replaced(anna);
      assertEquals((await undo(journal!, admin)).failed, []);
      assertEquals(await world(), start);
    });

    await t.step('it takes the very path of a photo of its name, and another when the album has one more so called', async () => {
      const named = `${COTTAGE}/lake-0.jpg`;
      await asAnna.shouldSucceed(`mv ${SMALL} ${named}`);
      const before = await world();
      const same = await replaced(anna, named);
      assertEquals([same.path, (await attrsOf(named)).sha256, await leadsTo(`${BEST}/coverPhoto`)], [named, 'c3', named]);
      assertEquals([(await undo(same.journal!)).failed, await world()], [[], before]);
      await asAnna.shouldSucceed(`mv ${named} ${SMALL}`);

      await asAnna.shouldSucceed(`mknode -t file ${named} --as mimetype=image/jpeg`);
      const taken = await world();
      const { path, journal } = await replaced(anna);
      assertEquals([path, await leadsTo(`${BEST}/coverPhoto`)], [`${COTTAGE}/lake-0 (2).jpg`, `${COTTAGE}/lake-0 (2).jpg`]);
      assertEquals([(await undo(journal!)).failed, await world()], [[], taken]);
      await asAnna.shouldSucceed(`rm ${named}`);
      assertEquals(await world(), start);
    });

    await t.step('a hidden photo gives its place to a file that is hidden too, neither of which the journal names', async () => {
      await asAnna.shouldSucceed(`access-set ${SMALL} --hide`);
      const before = await world();
      const { path, journal } = await replaced(anna);
      assertEquals([path, isHiddenMode((await vfs.get(ADMIN_ACCESS, PLACED)).props.mode)], [PLACED, true]);
      assertEquals((await anna.execJson<StagingJournalPage>('staging journal')).entries[0].summary, 'lake-0.jpg → Cottage, in place of a file');
      assertEquals([(await undo(journal!)).failed, await world()], [[], before]);
      await asAnna.shouldSucceed(`access-set ${SMALL} --unhide`);
    });

    await t.step('a camera and a text language somebody said follow, and undo takes them back', async () => {
      await cmd.shouldSucceed(`mkdir -p ${CAMERAS_ROOT} && mknode -t camera ${CAMERAS_ROOT}/box --as name=Box && chmod 0777 ${CAMERAS_ROOT}/box`);
      await asAnna.shouldSucceed(`camera-link --camera ${CAMERAS_ROOT}/box ${SMALL} && file-set-text-language ${SMALL} sv`);
      const before = [await world(), await tree(vfs, CAMERAS_ROOT)];
      const { journal, filled } = await replaced(anna);
      const { cameraPath, cameraManual, ocrLanguageManual } = await attrsOf(PLACED);
      assertEquals([cameraPath, cameraManual, ocrLanguageManual], [`${CAMERAS_ROOT}/box`, true, 'sv']);
      assertEquals(filled.filter((field) => field === 'camera' || field === 'language'), ['camera', 'language']);
      assertEquals((await undo(journal!)).failed, []);
      assertEquals([await world(), await tree(vfs, CAMERAS_ROOT)], before);
      await asAnna.shouldSucceed(`camera-link --clear ${SMALL} && file-set-text-language ${SMALL} auto`);
    });
  }));

Deno.test({ name: 'what staging replace refuses changes nothing', sanitizeResources: false, sanitizeOps: false }, (t) =>
  withShelf(async (shelf) => {
    const { vfs, admin, anna, cmd, asAnna, owner, world } = shelf;
    const set = (path: string, attrs: Record<string, unknown>) => vfs.update(ADMIN_ACCESS, path, { attrs });
    const start = await world();
    const refused = async (line: string, says: string, by = anna) => {
      const before = await world();
      assertStringIncludes((await by.exec(line)).error ?? '', says);
      assertEquals(await world(), before);
    };

    await t.step('what is not her staged file and a photo in the library', async () => {
      await refused('staging replace', 'takes a library photo, then the staged file');
      await refused(`${replaceLine()} ${OTHER}`, 'takes a library photo, then the staged file');
      await refused(replaceLine(SMALL, OTHER), `not a file staged by anna: ${OTHER}`);
      await refused(replaceLine(`${BATCH}/lake-1.jpg`), 'not in the library');
      await refused(replaceLine(`${BEST}/dusk-small.jpg`), 'is a link: name what it leads to');
      await refused(replaceLine(COTTAGE), 'not a photo, video or recording');
      await refused(`${replaceLine()} --user anna`, 'run it as anna', admin);
    });

    await t.step('two that are not one picture, or are one file', async () => {
      await set(STAGED, { mimetype: 'video/mp4' });
      await refused(replaceLine(), 'are not of one kind');
      await set(STAGED, { mimetype: 'text/plain' });
      await refused(replaceLine(), 'not a photo, video or recording');
      await set(STAGED, { mimetype: 'image/jpeg', sha256: 'a1' });
      await refused(replaceLine(), 'byte for byte: keep the one in the library');
      await set(STAGED, { sha256: 'c3' });
    });

    await t.step('a photo she may not change, and one with a name elsewhere', async () => {
      const [theirs] = await stagePhotos(vfs, BEST, 'theirs', 1, { uid: 3300, gid: 1002 });
      await refused(replaceLine(theirs), `you may not change ${BEST}`);
      await cmd.shouldSucceed(`rm ${theirs}`);
      const { uid, mode, acl } = (await vfs.get(ADMIN_ACCESS, SMALL)).props;
      await vfs.update(ADMIN_ACCESS, SMALL, { props: { uid: 3300, mode: 0o644, acl: [] } });
      await refused(replaceLine(), `you may not change ${SMALL}`);
      await vfs.update(ADMIN_ACCESS, SMALL, { props: { uid, mode, acl } });
      await asAnna.shouldSucceed(`ln ${SMALL} ${COTTAGE}/again.jpg`);
      await refused(replaceLine(), 'has another path too');
      await asAnna.shouldSucceed(`rm -r ${COTTAGE}/again.jpg`);
    });

    await t.step('one with something said about it that is its own', async () => {
      for (const [attrs, says] of [[{ textManual: true }, 'somebody wrote the text in it by hand']] as const) {
        await set(SMALL, attrs);
        await refused(replaceLine(), `${says}, which would be lost with ${SMALL}`);
        await set(SMALL, { textManual: null });
      }
      await vfs.createTree(ADMIN_ACCESS, `${SMALL}/metadata`, [
        { type: 'file', name: 'transcript', props: owner, attrs: {}, children: [{ type: 'directory', name: 'speakers', props: owner, attrs: {} }] },
        { type: 'file', name: 'chapters', props: owner, attrs: {} },
      ]);
      const under = (name: string) => `${SMALL}/metadata/${name}`;
      const cases: [string, Record<string, unknown>, string][] = [
        ['transcript', { editedAt: '2026-10-18T10:00:00Z' }, 'somebody wrote or corrected what is said in it'],
        ['chapters', { handAdded: [12] }, 'somebody set its chapters by hand'],
        ['chapters', { handRemoved: [12] }, 'somebody set its chapters by hand'],
        ['transcript/speakers', { clearedTurns: [[1, 2]] }, 'somebody said who speaks in it'],
      ];
      for (const [name, attrs, says] of cases) {
        await set(under(name), attrs);
        await refused(replaceLine(), says);
        await set(under(name), Object.fromEntries(Object.keys(attrs).map((key) => [key, null])));
      }
      await vfs.create(ADMIN_ACCESS, 'embedding', under('transcript/speakers'), 's0', {
        props: owner,
        attrs: { embeddingType: 'voice', capacity: 8, personSource: 'manual' },
      });
      await refused(replaceLine(), 'somebody said who speaks in it');
      await cmd.shouldSucceed(`rm -r ${under('transcript')} ${under('chapters')}`);
      assertEquals(await world(), start);
    });

    await t.step('one a link opens that only its maker may move, whom it does not stop', async () => {
      const { link } = await admin.execJson<ShareLinkCreated>(`share-link create ${SMALL} --as archive --never`);
      await refused(replaceLine(), 'that only whoever made it can move');
      await cmd.shouldSucceed(`share-link remove ${link.id}`);
      const own = await anna.execJson<ShareLinkCreated>(`share-link create ${SMALL} --as anna --never`);
      await replaced(anna).then(({ journal }) => shelf.undo(journal!));
      await asAnna.shouldSucceed(`share-link remove ${own.link.id}`);
      assertEquals(await world(), start);
    });

    await t.step('one on other storage', async () => {
      const far = `${ALBUMS_ROOT}/Far`;
      await cmd.shouldSucceed(`mount ${far} memory && chown anna ${far} && chmod 0777 ${far}`);
      const [photo] = await stagePhotos(vfs, far, 'far', 1, owner);
      assertStringIncludes((await anna.exec(replaceLine(photo))).error ?? '', `${far} is on other storage than ${STAGED}`);
      assertEquals([await vfs.exists(ADMIN_ACCESS, photo), await vfs.exists(ADMIN_ACCESS, STAGED)], [true, true]);
      await cmd.shouldSucceed(`unmount ${far}`);
    });
  }));

Deno.test({ name: 'what happened between a replacement and its undo', sanitizeResources: false, sanitizeOps: false }, (t) =>
  withShelf(async (shelf) => {
    const { vfs, admin, anna, cmd, asAnna, asBerta, world, undo, opened, starsOf } = shelf;
    const attrsOf = async (path: string) => (await vfs.get<Record<string, unknown>>(ADMIN_ACCESS, path)).attrs;
    const propsOf = async (path: string) => {
      const { uid, gid, mode, acl } = (await vfs.get(ADMIN_ACCESS, path)).props;
      return { uid, gid, mode, acl: acl ?? [] };
    };
    const files = (answer: StagingUndoResult) => answer.failed.flatMap((each) => each.files);
    const refusedUndo = async (entry: string, says: string) => {
      const before = await world();
      assertStringIncludes((await anna.exec(`staging undo ${entry}`)).error ?? '', says);
      assertEquals([await isUndone(vfs, entry), await world()], [false, before]);
    };
    const start = await world();

    await t.step('what was made of the file in the library is the photo’s: comments, stars, share links, albums', async () => {
      const more = `${ALBUMS_ROOT}/More`;
      const { journal } = await replaced(anna);
      await asBerta.shouldSucceed(`comment add ${PLACED} --body 'So much sharper'`);
      await cmd.shouldSucceed(`star ${PLACED} && share-link create ${PLACED} && album create ${more} && album add ${more} ${PLACED}`);
      assertEquals((await undo(journal!)).failed, []);
      assertEquals((await anna.execJson<CommentEntry[]>(`comment list ${SMALL}`)).map((each) => each.body), ['Taken from the jetty', 'So much sharper']);
      assertEquals([await opened(), await starsOf('admin')], [[SMALL, SMALL, SMALL], [SMALL]]);
      assertEquals((await vfs.get(ADMIN_ACCESS, `${more}/lake-0.jpg`, { follow: false })).props.softlink, SMALL);
      assertEquals((await world()).inbox, start.inbox);
      const [{ slug }] = (await admin.execJson<(CommentEntry & { slug: string })[]>(`comment list ${SMALL}`)).filter((each) => each.body !== 'Taken from the jetty');
      await cmd.shouldSucceed(`rm ${SMALL}/comments/${slug} && star -d ${SMALL} && rm -r ${more}`);
    });

    await t.step('what was changed on the file itself stays with it, and is told of', async () => {
      const { journal } = await replaced(anna);
      await asAnna.shouldSucceed(`file-set-description ${PLACED} --text 'Dusk, seen from the jetty'`);
      assertEquals(files(await undo(journal!)), [`${STAGED} (description)`]);
      assertEquals([(await attrsOf(STAGED)).description, (await attrsOf(SMALL)).description], ['Dusk, seen from the jetty', 'Dusk over the bay']);
      await vfs.update(ADMIN_ACCESS, STAGED, { attrs: { description: null } });
    });

    await t.step('the album renamed, and shared otherwise: the photo is there, shared as it is, and the file as it was', async () => {
      const cabin = `${ALBUMS_ROOT}/Cabin`;
      const staged = await propsOf(STAGED);
      const { journal } = await replaced(anna);
      await asAnna.shouldSucceed(`mv ${COTTAGE} ${cabin} && access-set ${cabin} -b --mode=0750`);
      assertEquals((await undo(journal!)).failed, []);
      const { mode, acl } = await propsOf(`${cabin}/dusk-small.jpg`);
      assertEquals([mode, acl.filter((entry) => entry.gid !== undefined), await propsOf(STAGED)], [(await propsOf(`${cabin}/dawn.jpg`)).mode, [], staged]);
      assertEquals((await vfs.get(ADMIN_ACCESS, `${BEST}/coverPhoto`, { follow: false })).props.softlink, `${cabin}/dusk-small.jpg`);
      await asAnna.shouldSucceed(`mv ${cabin} ${COTTAGE} && access-set ${COTTAGE} --mode=0755 -m g:users:rwx`);
    });

    await t.step('the photo restored by hand has its place again', async () => {
      const before = await world();
      const { journal, batch } = await replaced(anna);
      await asAnna.shouldSucceed(`trash restore ${batch}`);
      assertEquals([await vfs.exists(ADMIN_ACCESS, SMALL), await vfs.exists(ADMIN_ACCESS, PLACED)], [true, true]);
      assertEquals([(await undo(journal!)).failed, await world()], [[], before]);
    });

    await t.step('it is refused while the two cannot change places, and can be undone later', async () => {
      const before = await world();
      const { journal } = await replaced(anna);
      const aside = `${ALBUMS_ROOT}/Aside`;
      await asAnna.shouldSucceed(`mknode -t album ${aside} && mv ${PLACED} ${aside}/lake-0.jpg`);
      await refusedUndo(journal!, `lake-0.jpg is not in ${COTTAGE} any more, but at ${aside}/lake-0.jpg: put it back there first`);
      await asAnna.shouldSucceed(`mv ${aside}/lake-0.jpg ${PLACED} && rm ${aside} && mknode -t file ${STAGED}`);
      await refusedUndo(journal!, `something else is at ${STAGED} now`);
      await asAnna.shouldSucceed(`rm ${STAGED} && mv ${BATCH} ${BATCH}-old`);
      await refusedUndo(journal!, 'is not there any more: make that folder again first');
      await asAnna.shouldSucceed(`mv ${BATCH}-old ${BATCH}`);
      assertEquals([(await undo(journal!)).failed, await world()], [[], before]);
    });

    await t.step('the photo emptied from the trash cannot have its place back', async () => {
      const { journal, batch } = await replaced(anna, OTHER, `${BATCH}/pier-0.jpg`);
      await asAnna.shouldSucceed(`trash empty ${batch}`);
      await refusedUndo(journal!, 'dawn.jpg is not in the trash any more, so it cannot have its place back');
    });

    await t.step('one replaced twice is given back the newest first', async () => {
      const before = await world();
      const first = await replaced(anna);
      const second = await replaced(anna, PLACED, `${BATCH}/pier-1.jpg`);
      await refusedUndo(first.journal!, `lake-0.jpg is not in ${COTTAGE} any more`);
      assertEquals((await undo(second.journal!)).failed, []);
      assertEquals([(await undo(first.journal!)).failed, await world()], [[], before]);
    });

    await t.step('one that fails half-way is undone at once', async () => {
      const before = await world();
      const { error } = await anna.exec(`share-link() { echo 'no such link' >&2; return 1; }; ${replaceLine()}`);
      assertStringIncludes(error ?? '', 'nothing was replaced: no such link');
      assertEquals(await world(), before);
      const { entries: [entry] } = await anna.execJson<StagingJournalPage>('staging journal');
      assertEquals([entry.action, await isUndone(vfs, entry.id)], ['replace', true]);
      await asAnna.shouldSucceed('unset -f share-link');
    });
  }));
