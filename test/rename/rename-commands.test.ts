/**
 * album-rename, location-rename and camera-rename give what is there slugs in the style of its kind
 * (person-rename has a test of its own), and the commands that write a name take the slug along.
 */

import { ALBUMS_ROOT, CAMERAS_ROOT, LOCATIONS_ROOT, PEOPLE_ROOT } from '@archive/paths';
import type { RenameAnswer } from '@archive/rename/api';
import { assertEquals, assertStringIncludes } from '@std/assert';
import { createTestContext, testCommands } from '@ein/testing';

const testCtx = createTestContext({ modules: ['archive'] });

Deno.test({ name: 'renaming albums, locations and cameras', sanitizeResources: false, sanitizeOps: false }, async (t) => {
  await testCtx.setup();
  const client = await testCtx.server.createShellClient();
  const cmd = testCommands(client);
  const named = async (root: string) => (await client.execJson<string[]>(`ls ${root}`)).filter((name) => name !== 'unknown').sort();
  const softlink = async (path: string) => (await client.execJson<{ softlink?: string }>(`props -L ${path}`)).softlink;
  const moved = (answer: RenameAnswer) => answer.renamed.map((each) => [each.from, each.to].map((path) => path.slice(path.lastIndexOf('/') + 1))).sort();

  try {
    await cmd.shouldSucceed(`mkdir -p ${ALBUMS_ROOT} ${LOCATIONS_ROOT} ${CAMERAS_ROOT} ${PEOPLE_ROOT} /photos`);
    for (const name of ['Sommar 2020', 'Midsommar på Exempelön', 'Jul_2019']) {
      await cmd.shouldSucceed(`mknode -t album "${ALBUMS_ROOT}/${name}" --as name='${name}' && mkdir "${ALBUMS_ROOT}/${name}/files"`);
    }
    await cmd.shouldSucceed(`mknode -t file "${ALBUMS_ROOT}/Sommar 2020/files/1.jpg"`);
    await cmd.shouldSucceed(`ln -s "${ALBUMS_ROOT}/Sommar 2020/files/1.jpg" "${ALBUMS_ROOT}/Jul_2019/1.jpg"`);
    await cmd.shouldSucceed(`mknode -t location ${LOCATIONS_ROOT}/exempelgatan-1 --as name='Exempelgatan 1'`);
    await cmd.shouldSucceed(`mknode -t camera ${CAMERAS_ROOT}/exempel-x100 --as name='Exempel X100'`);
    await cmd.shouldSucceed(`mknode -t file /photos/2.jpg --as cameraPath=${CAMERAS_ROOT}/exempel-x100`);

    await t.step('--all --dry-run says what each would get, and changes nothing', async () => {
      const answer = await client.execJson<RenameAnswer>('album-rename --all --dry-run');
      assertEquals([answer.ok, moved(answer)], [true, [['Midsommar på Exempelön', 'Midsommar_Pa_Exempelon'], ['Sommar 2020', 'Sommar_2020']]]);
      assertEquals(answer.renamed.find((each) => each.name === 'Sommar 2020')?.links, 1);
      assertEquals(await named(ALBUMS_ROOT), ['Jul_2019', 'Midsommar på Exempelön', 'Sommar 2020']);
    });

    await t.step('--all writes every slug of the kind in its style, and what refers to it follows', async () => {
      assertEquals((await client.execJson<RenameAnswer>('album-rename --all')).ok, true);
      assertEquals(await named(ALBUMS_ROOT), ['Jul_2019', 'Midsommar_Pa_Exempelon', 'Sommar_2020']);
      assertEquals(await softlink(`${ALBUMS_ROOT}/Jul_2019/1.jpg`), `${ALBUMS_ROOT}/Sommar_2020/files/1.jpg`);
      assertEquals(moved(await client.execJson<RenameAnswer>('location-rename --all')), [['exempelgatan-1', 'Exempelgatan_1']]);
      const camera = await client.execJson<RenameAnswer>('camera-rename --all');
      assertEquals([moved(camera), camera.renamed[0].kept], [[['exempel-x100', 'Exempel_X100']], 1]);
      assertEquals((await client.execJson<{ cameraPath: string }>('attrs /photos/2.jpg')).cameraPath, `${CAMERAS_ROOT}/Exempel_X100`);
      for (const kind of ['album', 'location', 'camera']) assertEquals((await client.execJson<RenameAnswer>(`${kind}-rename --all`)).renamed, []);
    });

    await t.step('one is given a slug, and what is of another kind is refused', async () => {
      assertEquals(moved(await client.execJson<RenameAnswer>(`album-rename Sommar_2020 --slug 'sommaren i exempelby'`)), [['Sommar_2020', 'Sommaren_I_Exempelby']]);
      const refused = await client.exec(`camera-rename ${ALBUMS_ROOT}/Jul_2019 --slug X`);
      assertStringIncludes(refused.error ?? '', 'not a camera');
      await cmd.shouldFail('album-rename');
      await cmd.shouldFail('location-rename --all Exempelgatan_1');
    });

    await t.step('a name written takes the slug along, and the command says where', async () => {
      const at = async (command: string) => (await client.execJson<{ path: string }>(command)).path;
      assertEquals(await at(`album set ${ALBUMS_ROOT}/Jul_2019 name 'Julen 2019'`), `${ALBUMS_ROOT}/Julen_2019`);
      assertEquals(await at(`album set ${ALBUMS_ROOT}/Julen_2019 description 'Hemma'`), `${ALBUMS_ROOT}/Julen_2019`);
      assertEquals(await at(`location-update ${LOCATIONS_ROOT}/Exempelgatan_1 --name 'Mormors hus'`), `${LOCATIONS_ROOT}/Mormors_Hus`);
      assertEquals(await at(`camera-update ${CAMERAS_ROOT}/Exempel_X100 --name 'Annas Exempel X100' --make Exempel --model X100`), `${CAMERAS_ROOT}/Annas_Exempel_X100`);
      assertEquals((await client.execJson<{ cameraPath: string }>('attrs /photos/2.jpg')).cameraPath, `${CAMERAS_ROOT}/Annas_Exempel_X100`);
      await cmd.shouldSucceed(`mknode -t person ${PEOPLE_ROOT}/Anna_Ek --as name='Anna Ek' && ln -s ${PEOPLE_ROOT}/Anna_Ek /photos/2.jpg/Anna_Ek`);
      assertEquals(await at(`person-update ${PEOPLE_ROOT}/Anna_Ek --name 'Anna Lind'`), `${PEOPLE_ROOT}/Anna_Lind`);
      assertEquals(await softlink('/photos/2.jpg/Anna_Lind'), `${PEOPLE_ROOT}/Anna_Lind`);
      assertEquals(await at(`person-update ${PEOPLE_ROOT}/Anna_Lind --born 1950`), `${PEOPLE_ROOT}/Anna_Lind`);
    });
  } finally {
    client.close();
    await testCtx.teardown();
  }
});
