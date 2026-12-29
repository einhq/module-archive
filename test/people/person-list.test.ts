/** `person-list`: the named people with the number of files each is in, by name or by count. */

import { PEOPLE_ROOT } from '@archive/paths';
import { createRelationPair } from '@archive/people/genealogy';
import { USERS_PATH } from '@ein/paths';
import { assertEquals } from '@std/assert';
import { ADMIN_ACCESS, assertFailure, createTestContext } from '@ein/testing';
import type { PersonListEntry } from '@archive/people/api';
import type { TrashPutResult, TrashRestoreResult } from '@ein/api';
import { REGION_TYPE } from '@archive/media/regions';

const testCtx = createTestContext({ modules: ['archive'] });

Deno.test({ name: 'person-list', sanitizeResources: false, sanitizeOps: false }, async (t) => {
  const { vfs } = await testCtx.setup();
  const client = await testCtx.server.createShellClient();

  const mkperson = (slug: string, attrs: Record<string, unknown>) => vfs.create(ADMIN_ACCESS, 'person', PEOPLE_ROOT, slug, { props: { mode: 0o755 }, attrs });

  /** `count` face regions on one picture, all assigned to `personId`. */
  const faces = async (picture: string, personId: string, count: number) => {
    const file = await vfs.ensure(ADMIN_ACCESS, 'directory', '/tmp', picture);
    await vfs.ensure(ADMIN_ACCESS, 'directory', `/tmp/${picture}`, 'regions');
    for (let i = 0; i < count; i++) {
      await vfs.create(ADMIN_ACCESS, REGION_TYPE, `/tmp/${picture}/regions`, `face-${i}`, { attrs: { personId, fileId: file.id } });
    }
  };

  try {
    const anna = await mkperson('anna', { name: 'Anna Andersson', born: '1950-03-01' });
    const bert = await mkperson('bert', { name: 'Bert Berg', birthname: 'Bert Ek', died: '2001' });
    await mkperson('placeholder', { name: '? Carlsson' });
    await vfs.ensure(ADMIN_ACCESS, 'directory', PEOPLE_ROOT, 'unknown');
    await faces('a.jpg', anna.id, 2);
    await faces('b.jpg', bert.id, 1);
    await faces('c.jpg', bert.id, 1);

    await t.step('lists named people by name, placeholder names last, a picture counted once', async () => {
      const people = await client.execJson<PersonListEntry[]>('person-list');
      assertEquals(people.map((p) => p.id), ['anna', 'bert', 'placeholder']);
      assertEquals(people[0], { id: 'anna', path: `${PEOPLE_ROOT}/anna`, name: 'Anna Andersson', born: '1950-03-01', pictures: 1 });
      assertEquals(people[1].birthname, 'Bert Ek');
      assertEquals(people[2].pictures, 0);
    });

    await t.step('says where the portrait of someone who has one is', async () => {
      await vfs.create(ADMIN_ACCESS, 'softlink', `${PEOPLE_ROOT}/anna`, 'coverPhoto', { props: { mode: 0o777, softlink: '/tmp/a.jpg/regions/face-0/image.avif' } });
      for (const sort of ['name', 'family']) {
        const people = await client.execJson<PersonListEntry[]>(`person-list --sort ${sort}`);
        assertEquals(people.map((p) => p.cover), ['/tmp/a.jpg/regions/face-0/image.avif', undefined, undefined]);
      }
    });

    await t.step('sorts by count and limits', async () => {
      const people = await client.execJson<PersonListEntry[]>('person-list --sort count --limit 2');
      assertEquals(people.map((p) => [p.id, p.pictures]), [['bert', 2], ['anna', 1]]);
    });

    await t.step('leaves out people in fewer than --min files', async () => {
      const people = await client.execJson<PersonListEntry[]>('person-list --min 1');
      assertEquals(people.map((p) => p.id), ['anna', 'bert']);
    });

    await t.step('leaves out a picture in the trash until it is restored', async () => {
      const [entry] = (await client.execJson<TrashPutResult>('trash put /tmp/c.jpg')).entries;
      try {
        assertEquals((await client.execJson<PersonListEntry[]>('person-list')).find((p) => p.id === 'bert')?.pictures, 1);
      } finally {
        await client.execJson<TrashRestoreResult>(`trash restore ${entry.id}`);
      }
      assertEquals((await client.execJson<PersonListEntry[]>('person-list')).find((p) => p.id === 'bert')?.pictures, 2);
    });

    await t.step('--sort family is by name for a reader whose account names no person, and counts nothing', async () => {
      const people = await client.execJson<PersonListEntry[]>('person-list --sort family');
      assertEquals(people.map((p) => [p.id, p.relation, p.pictures]), [['anna', undefined, undefined], ['bert', undefined, undefined], ['placeholder', undefined, undefined]]);
    });

    await t.step("orders the names as the archive's language does: Å among A in English, after Z in Swedish", async () => {
      await mkperson('asa', { name: 'Åsa Åberg' });
      await mkperson('zeb', { name: 'Zeb Zorn' });
      const names = async (sort: string) => (await client.execJson<PersonListEntry[]>(`person-list --sort ${sort}`)).map((person) => person.name);
      try {
        for (const sort of ['name', 'family']) assertEquals(await names(sort), ['Anna Andersson', 'Åsa Åberg', 'Bert Berg', 'Zeb Zorn', '? Carlsson']);
        await client.exec(`echo "export CFG_LANGUAGE='sv'" >> /etc/config`);
        for (const sort of ['name', 'family']) assertEquals(await names(sort), ['Anna Andersson', 'Bert Berg', 'Zeb Zorn', 'Åsa Åberg', '? Carlsson']);
      } finally {
        await client.exec(`config unset CFG_LANGUAGE`);
        await client.exec(`rm -r ${PEOPLE_ROOT}/asa ${PEOPLE_ROOT}/zeb`);
      }
    });

    await t.step('--sort family puts the reader and their close family first, each named by their nearest tie', async () => {
      const add = async (slug: string, name: string, gender: string, born: string) => await mkperson(slug, { name, gender, born });
      await add('me', 'Zara Zetterberg', 'female', '1980');
      await add('partner', 'Ypsilon Yng', 'male', '1979');
      await add('former', 'Fredrik Former', 'male', '1978');
      await add('young', 'Kid Young', 'male', '2012');
      await add('old', 'Kid Old', 'female', '2010');
      await add('mother', 'Moa Mor', 'female', '1955');
      await add('father', 'Fabian Far', 'male', '1953');
      await add('brother', 'Bror Broman', 'male', '1985');
      await add('half', 'Hilda Halv', 'female', '1990');
      await add('grandchild', 'Gry Grand', 'female', '2035');
      await add('grandfather', 'Gustav Gammal', 'male', '1920');
      await add('brothers-wife', 'Svea Inga', 'female', '1986');
      await add('brothers-ex', 'Xenia Ex', 'female', '1984');
      await add('niece', 'Nina Niece', 'female', '2008');
      await add('nieces-husband', 'Nils Man', 'male', '2007');
      await add('nieces-son', 'Noel Son', 'male', '2034');
      await add('son-in-law', 'Sven Svärson', 'male', '2009');
      await add('grandchilds-husband', 'Hugo Husband', 'male', '2034');
      await add('great', 'Greta Gammelmormor', 'female', '1890');
      const path = (slug: string) => `${PEOPLE_ROOT}/${slug}`;
      const parent = (child: string, of: string) =>
        createRelationPair(vfs, ADMIN_ACCESS, { aLink: `${path(child)}/parents/${of}`, aTarget: path(of), bLink: `${path(of)}/children/${child}`, bTarget: path(child) });
      const couple = (a: string, b: string, to?: string) =>
        createRelationPair(vfs, ADMIN_ACCESS, {
          aLink: `${path(a)}/partners/${b}`,
          aTarget: path(b),
          bLink: `${path(b)}/partners/${a}`,
          bTarget: path(a),
          ...(to ? { to } : {}),
        });
      await couple('me', 'partner');
      await couple('me', 'former', '2005');
      await couple('brother', 'brothers-wife');
      await couple('brother', 'brothers-ex', '2006');
      await couple('niece', 'nieces-husband');
      await couple('old', 'son-in-law');
      await couple('grandchild', 'grandchilds-husband');
      for (
        const [child, of] of [
          ['young', 'me'],
          ['old', 'me'],
          ['me', 'mother'],
          ['me', 'father'],
          ['brother', 'mother'],
          ['brother', 'father'],
          ['half', 'father'],
          ['grandchild', 'old'],
          ['niece', 'brother'],
          ['niece', 'brothers-wife'],
          ['nieces-son', 'niece'],
          ['mother', 'grandfather'],
          ['grandfather', 'great'],
        ]
      ) {
        await parent(child, of);
      }
      await vfs.create(ADMIN_ACCESS, 'softlink', `${USERS_PATH}/admin`, 'person', { props: { softlink: path('me') } });

      const people = await client.execJson<PersonListEntry[]>('person-list --sort family');
      assertEquals(people.map((p) => [p.id, p.relation]), [
        ['me', 'you'],
        ['partner', 'partner'],
        ['old', 'daughter'],
        ['young', 'son'],
        ['son-in-law', 'son-in-law'],
        ['father', 'father'],
        ['mother', 'mother'],
        ['brother', 'brother'],
        ['half', 'half-sister'],
        ['grandchild', 'granddaughter'],
        ['grandchilds-husband', "granddaughter's partner"],
        ['grandfather', 'grandfather'],
        ['brothers-wife', 'sister-in-law'],
        ['niece', 'niece'],
        ['nieces-husband', "niece's partner"],
        ['nieces-son', 'grandnephew'],
        ['anna', undefined],
        ['bert', undefined],
        ['former', undefined],
        ['great', undefined],
        ['brothers-ex', undefined],
        ['placeholder', undefined],
      ]);
    });

    await t.step('--sort family names the relatives in the language of the archive', async () => {
      await client.exec(`echo "export CFG_LANGUAGE='sv'" >> /etc/config`);
      const people = await client.execJson<PersonListEntry[]>('person-list --sort family');
      assertEquals(people.filter((p) => p.relation).map((p) => [p.id, p.relation]), [
        ['me', 'du'],
        ['partner', 'partner'],
        ['old', 'dotter'],
        ['young', 'son'],
        ['son-in-law', 'svärson'],
        ['father', 'far'],
        ['mother', 'mor'],
        ['brother', 'bror'],
        ['half', 'halvsyster'],
        ['grandchild', 'dotterdotter'],
        ['grandchilds-husband', 'dotterdotters partner'],
        ['grandfather', 'morfar'],
        ['brothers-wife', 'svägerska'],
        ['niece', 'brorsdotter'],
        ['nieces-husband', 'brorsdotters partner'],
        ['nieces-son', 'brorsdotters son'],
      ]);
    });

    await t.step('refuses an unknown sort', async () => {
      assertFailure(await client.exec('person-list --sort age'));
    });
  } finally {
    client.close();
    await testCtx.teardown();
  }
});
