/** person-rename: a person at another slug, with everything that named the old one. */

import { PEOPLE_ROOT } from '@archive/paths';
import type { PersonRenameAnswer } from '@archive/people/api';
import { assertEquals, assertStringIncludes } from '@std/assert';
import { createTestContext, testCommands } from '@ein/testing';

const testCtx = createTestContext({ modules: ['archive'] });

Deno.test({ name: 'person-rename', sanitizeResources: false, sanitizeOps: false }, async (t) => {
  await testCtx.setup();
  const client = await testCtx.server.createShellClient();
  const cmd = testCommands(client);
  const people = async () => (await client.execJson<string[]>(`ls ${PEOPLE_ROOT}`)).filter((name) => name !== 'unknown').sort();
  const softlink = async (path: string) => (await client.execJson<{ softlink?: string }>(`props -L ${path}`)).softlink;
  const peer = async (path: string) => (await client.execJson<{ relation?: { peerLink?: string } }>(`attrs -L ${path}`)).relation?.peerLink;
  const at = (slug: string) => `${PEOPLE_ROOT}/${slug}`;

  try {
    await cmd.shouldSucceed(`mkdir -p ${PEOPLE_ROOT} /tmp/photo/people`);
    await cmd.shouldSucceed(`mknode -t person ${at('clara-pole')} --as name='Clara Pole'`);
    await cmd.shouldSucceed(`mknode -t person ${at('Åke_Pole')} --as name='Åke Pole'`);
    await cmd.shouldSucceed(`mknode -t person ${at('Ann_Pole')} --as name='Ann Pole'`);
    await cmd.shouldSucceed(`person-set-parent ${at('clara-pole')} ${at('Åke_Pole')}`);
    await cmd.shouldSucceed(`ln -s ${at('clara-pole')} /tmp/photo/people/clara-pole`);
    await cmd.shouldSucceed(`ln -s ${at('clara-pole')} /tmp/photo/photographer`);

    await t.step('a dry run lists what would change and changes nothing', async () => {
      const answer = await client.execJson<PersonRenameAnswer>('person-rename --all --dry-run --verbose');
      assertEquals([answer.ok, answer.dryRun, answer.failed], [true, true, []]);
      assertEquals(answer.renamed.map((r) => [r.from, r.to]).sort(), [[at('clara-pole'), at('Clara_Pole')], [at('Åke_Pole'), at('Ake_Pole')]]);
      const clara = answer.renamed.find((r) => r.name === 'Clara Pole')!;
      assertEquals([clara.links, clara.linksRenamed], [3, 2]);
      assertEquals(
        clara.linkList!.map((link) => link.path).sort(),
        ['/tmp/photo/people/clara-pole', '/tmp/photo/photographer', `${at('Åke_Pole')}/children/clara-pole`].sort(),
      );
      assertEquals(await people(), ['Ann_Pole', 'clara-pole', 'Åke_Pole']);
    });

    await t.step('--all gives everyone a slug in the style, and their links follow', async () => {
      const answer = await client.execJson<PersonRenameAnswer>('person-rename --all');
      assertEquals([answer.ok, answer.renamed.length], [true, 2]);
      assertEquals(await people(), ['Ake_Pole', 'Ann_Pole', 'Clara_Pole']);
      assertEquals(await softlink('/tmp/photo/people/Clara_Pole'), at('Clara_Pole'));
      assertEquals(await softlink('/tmp/photo/photographer'), at('Clara_Pole'));
      assertEquals(await softlink(`${at('Ake_Pole')}/children/Clara_Pole`), at('Clara_Pole'));
      assertEquals(await peer(`${at('Ake_Pole')}/children/Clara_Pole`), `${at('Clara_Pole')}/parents/Ake_Pole`);
      assertEquals(await peer(`${at('Clara_Pole')}/parents/Ake_Pole`), `${at('Ake_Pole')}/children/Clara_Pole`);
      await cmd.shouldSucceed('person-check');
    });

    await t.step('a second run finds nobody left', async () => {
      assertEquals((await client.execJson<PersonRenameAnswer>('person-rename --all')).renamed, []);
    });

    await t.step('--slug names the slug, written in the style, and a taken one is refused', async () => {
      const answer = await client.execJson<PersonRenameAnswer>(`person-rename Ann_Pole --slug 'ann åkesson'`);
      assertEquals(answer.renamed.map((r) => r.to), [at('Ann_Akesson')]);
      const refused = await client.exec(`person-rename ${at('Ann_Akesson')} --slug Clara_Pole`);
      assertEquals(refused.success, false);
      assertStringIncludes(refused.error ?? '', 'Clara_Pole');
      assertEquals(await people(), ['Ake_Pole', 'Ann_Akesson', 'Clara_Pole']);
    });

    await t.step('refuses what names nobody', async () => {
      await cmd.shouldFail('person-rename');
      await cmd.shouldFail('person-rename Nobody_Known');
      await cmd.shouldFail('person-rename --all Clara_Pole');
      await cmd.shouldFail('person-rename Clara_Pole Ake_Pole --slug X');
      await cmd.shouldFail('person-rename /tmp/photo');
    });
  } finally {
    client.close();
    await testCtx.teardown();
  }
});
