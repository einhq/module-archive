/**
 * person-prune takes away the unidentified people no face is sure enough to have started, and
 * leaves their faces for recognition to place again.
 */

import { PEOPLE_ROOT } from '@archive/paths';
import type { PruneResult } from '@archive/people/api';
import { UNKNOWN_ROOT } from '@archive/people/person';
import type { TrashPutResult } from '@ein/api';
import { ADMIN_ACCESS, createTestContext } from '@ein/testing';
import { assertEquals } from '@std/assert';

// An installation's archive is on a mount below a router's root, as here.
const testCtx = createTestContext({ modules: ['archive'], rootMount: true });

type Face = { confidence?: number; source?: string; locked?: boolean };

const NOBODY_KEPT = { placed: 0, voice: 0, described: 0, unreached: 0, changed: 0 };

Deno.test({ name: 'person-prune', sanitizeResources: false, sanitizeOps: false }, async (t) => {
  const { vfs } = await testCtx.setup();
  const client = await testCtx.server.createShellClient();

  const attrsOf = (path: string) => vfs.get<Record<string, unknown>>(ADMIN_ACCESS, path).then((node) => node.attrs);
  const exists = (path: string) => vfs.exists(ADMIN_ACCESS, path);

  /** A person, unnamed unless `named`, with the given faces, each in a picture of its own. */
  const seed = async (tag: string, faces: Face[], named = false) => {
    const parent = named ? PEOPLE_ROOT : UNKNOWN_ROOT;
    const path = `${parent}/${tag}`;
    const person = await vfs.create(ADMIN_ACCESS, 'person', parent, tag, {
      attrs: named
        ? { name: `Anna ${tag}` }
        : { name: `Unknown ${tag.slice(-6).toUpperCase()}`, unnamed: true, origin: 'face', createdBy: 'assign-faces', createdAt: '2026-07-01T00:00:00Z' },
    });
    await vfs.ensure(ADMIN_ACCESS, 'directory', path, 'events');
    const facePaths: string[] = [];
    for (const [i, { confidence = 0.8, source = 'auto', locked }] of faces.entries()) {
      const image = `/img/${tag}-${i}.jpg`;
      await client.exec(`mkdir -p /img && echo x > ${image} && mkdir -p ${image}/regions`);
      const fileId = (await vfs.get(ADMIN_ACCESS, image)).id;
      await vfs.create(ADMIN_ACCESS, 'media-region', `${image}/regions`, 'face-0', {
        attrs: {
          fileId,
          confidence,
          personId: person.id,
          personSource: source,
          personConfidence: 0.9,
          personAssignedAt: '2026-07-01T00:00:00Z',
          ...(locked ? { assignLocked: true } : {}),
        },
      });
      facePaths.push(`${image}/regions/face-0`);
    }
    return { id: person.id, path, facePaths };
  };

  const voice = async (tag: string, attrs: Record<string, unknown>) => {
    await client.exec(`echo x > /img/${tag}.mp3 && mkdir -p /img/${tag}.mp3/voices`);
    await vfs.create(ADMIN_ACCESS, 'embedding', `/img/${tag}.mp3/voices`, 'v0', { attrs: { embeddingType: 'voice', ...attrs } });
    return `/img/${tag}.mp3/voices/v0`;
  };

  try {
    await client.exec(`mkdir -p ${UNKNOWN_ROOT}`);

    await t.step('without --apply it says who would go and changes nothing', async () => {
      const blur = await seed('blur', [{ confidence: 0.72 }, { confidence: 0.94, source: 'cluster' }]);
      const sure = await seed('sure', [{ confidence: 0.72 }, { confidence: 0.95 }]);
      const empty = await seed('empty', []);
      const named = await seed('named', [{ confidence: 0.72 }], true);

      const would = await client.execJson<PruneResult>('person-prune');
      assertEquals(would, { minConfidence: 0.95, unnamed: 3, removed: 1, faces: 2, kept: NOBODY_KEPT, failed: [], applied: false });
      assertEquals((await attrsOf(blur.facePaths[0])).personId, blur.id);
      assertEquals(await exists(blur.path), true);

      assertEquals((await client.exec(`person-prune --apply ${sure.path}`)).success, false, 'it is not for one person');
      assertEquals(await exists(blur.path), true);

      const res = await client.execJson<PruneResult>('person-prune --apply');
      assertEquals(res, { ...would, applied: true });
      assertEquals(await exists(blur.path), false);
      for (const path of blur.facePaths) {
        const attrs = await attrsOf(path);
        // As freshly detected: no person, no trace of one, and not locked against joining somebody.
        for (const key of ['personId', 'personSource', 'personConfidence', 'personAssignedAt', 'assignLocked']) assertEquals(Object.hasOwn(attrs, key), false, key);
        assertEquals(typeof attrs.confidence, 'number');
      }
      // Somebody a sure face is among, an empty one and a named one all stay.
      assertEquals((await attrsOf(sure.facePaths[0])).personId, sure.id);
      assertEquals(await exists(empty.path), true);
      assertEquals((await attrsOf(named.facePaths[0])).personId, named.id);

      assertEquals((await client.execJson<PruneResult>('person-prune --apply')).removed, 0, 'nothing is left to do');
    });

    await t.step('a face somebody placed or locked, and a voice, keep the person', async () => {
      const placed = await seed('placed', [{}, { source: 'manual' }]);
      const carried = await seed('carried', [{ source: 'transfer' }]);
      const locked = await seed('locked', [{ locked: true }]);
      const heard = await seed('heard', [{}]);
      await voice('heard', { personId: heard.id, personSource: 'voice' });

      const res = await client.execJson<PruneResult>('person-prune --apply');
      assertEquals([res.removed, res.kept], [0, { ...NOBODY_KEPT, placed: 3, voice: 1 }]);
      for (const person of [placed, carried, locked, heard]) {
        assertEquals(await exists(person.path), true);
        for (const path of person.facePaths) assertEquals((await attrsOf(path)).personId, person.id);
      }
    });

    await t.step('something written on or linked to a person keeps them', async () => {
      const born = await seed('born', [{}]);
      await vfs.update(ADMIN_ACCESS, born.path, { attrs: { born: '1950' } });
      const called = await seed('called', [{}]);
      await client.exec(`person-update ${called.path} --name "Anna Andersson"`);
      assertEquals((await attrsOf(called.path)).unnamed, true, 'a name given this way leaves them unidentified');
      const event = await seed('event', [{}]);
      await vfs.create(ADMIN_ACCESS, 'event', `${event.path}/events`, 'moved', { attrs: {} });
      const comment = await seed('comment', [{}]);
      await vfs.create(ADMIN_ACCESS, 'directory', comment.path, 'comments');
      const filed = await seed('filed', [{}]);
      await vfs.link(ADMIN_ACCESS, filed.path, '/img', 'filed-twice');
      const linked = await seed('linked', [{}]);
      await vfs.create(ADMIN_ACCESS, 'softlink', '/img/linked-0.jpg', 'photographer', { props: { mode: 0o777, softlink: linked.path } });

      const res = await client.execJson<PruneResult>('person-prune --apply');
      assertEquals([res.removed, res.kept], [0, { ...NOBODY_KEPT, placed: 3, voice: 1, described: 6 }]);
    });

    await t.step('a face in a trash, or hidden from who runs it, keeps its person until it can be reached', async () => {
      const trashed = await seed('trashed', [{}, {}]);
      await client.execJson<TrashPutResult>(`trash put --batch /img/trashed-0.jpg`);
      const veiled = await seed('veiled', [{}]);
      await client.exec('access-set /img/veiled-0.jpg --hide --no-recursive');

      const res = await client.execJson<PruneResult>('person-prune --apply');
      assertEquals([res.removed, res.kept.unreached], [0, 2]);
      assertEquals((await attrsOf(trashed.facePaths[1])).personId, trashed.id);

      // A sure face counts wherever it is: this person is none of those to look at.
      const sure = await seed('suretrash', [{}, { confidence: 0.99 }]);
      await client.execJson<TrashPutResult>(`trash put --batch /img/suretrash-1.jpg`);
      assertEquals((await client.execJson<PruneResult>('person-prune --apply')).kept.unreached, 2);
      assertEquals(await exists(sure.path), true);

      const showing = await client.execJson<PruneResult>('JSON_OUTPUT= hidden on --password=admin | cat > /tmp-out; person-prune --apply');
      assertEquals([showing.removed, showing.kept.unreached], [1, 1]);
      assertEquals(await exists(veiled.path), false);
      assertEquals(Object.hasOwn(await attrsOf(veiled.facePaths[0]), 'personId'), false);
    });

    await t.step('a link in a trash keeps its person, and no longer once the trash is emptied', async () => {
      const linked = await seed('linkedtrash', [{}]);
      await client.exec(`mkdir -p /img/linking && ln -s ${linked.path} /img/linking/someone`);
      const { entries: [entry] } = await client.execJson<TrashPutResult>('trash put /img/linking');
      assertEquals((await client.execJson<PruneResult>('person-prune --apply')).removed, 0);
      assertEquals(await exists(linked.path), true);
      await client.exec(`trash empty ${entry.id}`);
      assertEquals((await client.execJson<PruneResult>('person-prune --apply')).removed, 1);
      assertEquals(await exists(linked.path), false);
    });

    await t.step('a voice seen speaking with a face that went names nobody', async () => {
      const seen = await seed('seen', [{}]);
      const path = await voice('seen', { asdPersonId: seen.id, asdScore: 0.9 });
      assertEquals((await client.execJson<PruneResult>('person-prune --apply')).removed, 1);
      assertEquals(Object.hasOwn(await attrsOf(path), 'asdPersonId'), false);
    });

    /** Run `during` once, just before the command's next call of `method`. */
    const before = (method: 'updateMany' | 'unlinkMany', during: () => Promise<unknown>) => {
      const target = vfs as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
      const original = target[method];
      target[method] = async (...args) => {
        target[method] = original;
        await during();
        return await original.apply(vfs, args);
      };
      return () => {
        target[method] = original;
      };
    };
    const changedIn = async (run: () => Promise<PruneResult>) => {
      const { kept, failed } = await run();
      assertEquals([kept.changed, failed], [1, []]);
    };
    const prune = () => client.execJson<PruneResult>('person-prune --apply');

    /** What `run` answers, with `during` run once the command has let go of the first batch's faces. */
    const afterClearing = async <T>(run: () => Promise<T>, during: () => Promise<unknown>): Promise<T> => {
      const { updateMany } = vfs;
      vfs.updateMany = async (access, refs, opts) => {
        vfs.updateMany = updateMany;
        const outcomes = await updateMany.call(vfs, access, refs, opts);
        await during();
        return outcomes as never;
      };
      try {
        return await run();
      } finally {
        vfs.updateMany = updateMany;
      }
    };

    await t.step('a sure face that joins after everyone was read keeps the person and all their faces', async () => {
      const joined = await seed('joined', [{}, {}]);
      await seed('sureone', [{ confidence: 0.99 }]);
      const sure = '/img/sureone-0.jpg/regions/face-0';
      const undo = before('updateMany', () => vfs.update(ADMIN_ACCESS, sure, { attrs: { personId: joined.id } }));
      try {
        await changedIn(prune);
      } finally {
        undo();
      }
      for (const path of [...joined.facePaths, sure]) assertEquals((await attrsOf(path)).personId, joined.id);
    });

    await t.step('a face confirmed while they are being taken away keeps the person and all their faces', async () => {
      const confirmed = await seed('confirmed', [{}, {}, { source: 'cluster' }]);
      const other = await seed('other', [{}]);
      const was = await attrsOf(confirmed.facePaths[2]);
      const undo = before('updateMany', () => vfs.update(ADMIN_ACCESS, confirmed.facePaths[1], { attrs: { personSource: 'manual' } }));
      try {
        await changedIn(prune);
      } finally {
        undo();
      }
      for (const path of confirmed.facePaths) assertEquals((await attrsOf(path)).personId, confirmed.id);
      assertEquals(await attrsOf(confirmed.facePaths[2]), was);
      assertEquals([await exists(confirmed.path), await exists(other.path)], [true, false]);
    });

    await t.step('whoever is given an event, a name or a face just before they are removed stays, with their faces', async () => {
      const event = await seed('lateevent', [{}]);
      const undoEvent = before('unlinkMany', () => vfs.create(ADMIN_ACCESS, 'event', `${event.path}/events`, 'moved', { attrs: {} }));
      try {
        const res = await client.exec('person-prune --apply');
        assertEquals(res.success, false, 'a person who could not be taken away is an error');
      } finally {
        undoEvent();
      }
      assertEquals([await exists(`${event.path}/events/moved`), (await attrsOf(event.facePaths[0])).personId], [true, event.id]);

      const late = await seed('late', [{}]);
      await changedIn(() => afterClearing(prune, () => vfs.update(ADMIN_ACCESS, late.path, { attrs: { name: 'Anna Andersson', unnamed: null } })));
      assertEquals([(await attrsOf(late.path)).name, (await attrsOf(late.facePaths[0])).personId], ['Anna Andersson', late.id]);

      const given = await seed('given', [{}]);
      await seed('giver', [{ confidence: 0.99, source: 'manual' }]);
      const sure = '/img/giver-0.jpg/regions/face-0';
      await changedIn(() => afterClearing(prune, () => vfs.update(ADMIN_ACCESS, sure, { attrs: { personId: given.id } })));
      for (const path of [given.facePaths[0], sure]) assertEquals((await attrsOf(path)).personId, given.id);
    });

    await t.step('whoever goes another way while their faces are let go of leaves no face behind', async () => {
      const tidied = await seed('tidied', [{}, {}]);
      const res = await afterClearing(() => client.execJson<PruneResult>('person-prune --apply'), async () => {
        await vfs.unlink(ADMIN_ACCESS, tidied.path, UNKNOWN_ROOT, { recursive: true });
      });
      assertEquals([res.removed, res.kept.changed, res.failed], [0, 0, []]);
      for (const path of tidied.facePaths) assertEquals(Object.hasOwn(await attrsOf(path), 'personId'), false);
    });

    await t.step('a face surer or locked by the time of its batch keeps the person', async () => {
      for (const attrs of [{ confidence: 0.99 }, { assignLocked: true }] as Record<string, unknown>[]) {
        const person = await seed(`found${Object.keys(attrs)[0].toLowerCase()}`, [{}, {}]);
        const undo = before('updateMany', () => vfs.update(ADMIN_ACCESS, person.facePaths[0], { attrs }));
        try {
          await changedIn(prune);
        } finally {
          undo();
        }
        for (const path of person.facePaths) assertEquals((await attrsOf(path)).personId, person.id);
      }
    });

    await t.step('a face said to be nobody while it is let go of is not given back', async () => {
      const denied = await seed('denied', [{}, {}]);
      await changedIn(() =>
        afterClearing(prune, async () => {
          await vfs.update(ADMIN_ACCESS, denied.facePaths[0], { attrs: { assignLocked: true } });
          await vfs.update(ADMIN_ACCESS, denied.path, { attrs: { born: '1950' } });
        })
      );
      assertEquals([(await attrsOf(denied.facePaths[0])).personId, (await attrsOf(denied.facePaths[1])).personId], [undefined, denied.id]);
    });

    await t.step('when the removal fails, everyone in the batch has their faces back', async () => {
      const people = [await seed('faila', [{}]), await seed('failb', [{}, {}])];
      const undo = before('unlinkMany', () => Promise.reject(new Error('the database went away')));
      try {
        assertEquals((await client.exec('person-prune --apply')).success, false);
      } finally {
        undo();
      }
      for (const { id, path, facePaths } of people) {
        assertEquals(await exists(path), true);
        for (const face of facePaths) assertEquals((await attrsOf(face)).personId, id);
      }
      assertEquals((await prune()).removed, people.length, 'and the next run takes them');
    });

    await t.step('naming and merging wait for a batch, and find it done', async () => {
      const blur = await seed('waited', [{}]);
      const wanted = await seed('wanted', [{}]);
      let named: Promise<{ success: boolean }> | undefined;
      const source = await seed('source', [{ confidence: 0.99 }]);
      let merged: Promise<{ success: boolean }> | undefined;
      const undo = before('unlinkMany', async () => {
        merged = client.exec(`person-merge ${source.path} ${blur.path}`);
        named = client.exec(`person-name ${wanted.path} --name "Bertil Andersson"`);
        await new Promise((resolve) => setTimeout(resolve, 200));
      });
      try {
        assertEquals((await client.execJson<PruneResult>('person-prune --apply')).removed, 2);
      } finally {
        undo();
      }
      assertEquals([(await named)?.success, await exists(`${PEOPLE_ROOT}/Bertil_Andersson`)], [false, false]);
      assertEquals((await merged)?.success, false, 'the person to merge into is gone');
      assertEquals((await attrsOf(source.facePaths[0])).personId, source.id);
      assertEquals(await exists(source.path), true);
    });

    await t.step('only an administrator runs it, and it does not say whose face is out of reach', async () => {
      await client.exec('user-create elsa && user-passwd elsa --new-password hunter2');
      const elsa = await testCtx.server.createShellClient({ username: 'elsa', password: 'hunter2' });
      try {
        assertEquals((await elsa.exec('person-prune')).success, false);
      } finally {
        await elsa.close();
      }
      const said = await client.execString('JSON_OUTPUT= person-prune --verbose');
      assertEquals([said.includes('trashed'), said.includes('1 with a face out of reach')], [false, true]);
    });

    await t.step('the limit is the setting', async () => {
      const middling = await seed('middling', [{ confidence: 0.8 }]);
      const set = await client.execJson<PruneResult>('CFG_FACE_MIN_CREATE_CONFIDENCE=0.75 person-prune');
      assertEquals([set.minConfidence, set.removed], [0.75, 0]);
      assertEquals((await client.execJson<PruneResult>('person-prune')).removed, 1);
      assertEquals(await exists(middling.path), true);
      assertEquals((await client.exec('CFG_FACE_MIN_CREATE_CONFIDENCE=0 person-prune --apply')).success, false);
    });
  } finally {
    await client.close();
    await testCtx.teardown();
  }
});
