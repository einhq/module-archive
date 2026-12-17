/** user-set-person: an account's `person` link, made, replaced and removed, by the administrator alone. */

import { PEOPLE_ROOT } from '@archive/paths';
import { assertEquals, assertStringIncludes } from '@std/assert';
import { createTestContext, testCommands } from '@ein/testing';

const testCtx = createTestContext({ modules: ['archive'] });

Deno.test({ name: 'user-set-person', sanitizeResources: false, sanitizeOps: false }, async (t) => {
  await testCtx.setup();
  const client = await testCtx.server.createShellClient();
  const cmd = testCommands(client);
  const helen = `${PEOPLE_ROOT}/helen-okafor`;
  const ola = `${PEOPLE_ROOT}/ola-okafor`;
  const whoami = async (user: string) => (await client.execJson<{ username: string; personPath?: string }[]>('user-list')).find((u) => u.username === user)?.personPath;

  try {
    await cmd.shouldSucceed(`person-create ${helen} --name 'Helen Okafor'`);
    await cmd.shouldSucceed(`person-create ${ola} --name 'Ola Okafor'`);
    await cmd.shouldSucceed('user-create helen');
    await cmd.shouldSucceed('user-passwd helen --new-password secret1');
    await cmd.shouldSucceed('user-create ola');

    await t.step('links an account to a person, through the user group', async () => {
      await cmd.shouldSucceed(`user set-person helen ${helen}`);
      assertEquals(await whoami('helen'), helen);
      const asHelen = await testCtx.server.createShellClient({ username: 'helen', password: 'secret1' });
      try {
        assertEquals((await asHelen.execJson<{ personPath?: string }>('user-whoami')).personPath, helen);
      } finally {
        asHelen.close();
      }
    });

    await t.step('replaces the link, and says what it was', async () => {
      await cmd.shouldSucceed(`user-set-person helen ${ola}`);
      assertEquals(await client.execJson(`user-set-person helen ${helen}`), { user: 'helen', person: helen, previous: ola });
      assertEquals(await whoami('helen'), helen);
    });

    await t.step('refuses a person another account has, what is no person, and an unknown account', async () => {
      assertStringIncludes((await client.exec(`user-set-person ola ${helen}`)).error ?? '', "already the person of 'helen'");
      await cmd.shouldFail(`user-set-person ola ${PEOPLE_ROOT}`);
      await cmd.shouldFail(`user-set-person ola ${PEOPLE_ROOT}/nobody`);
      await cmd.shouldFail(`user-set-person nobody ${ola}`);
      await cmd.shouldFail('user-set-person ola');
      await cmd.shouldFail(`user-set-person ola ${ola} --none`);
      assertEquals(await whoami('ola'), undefined);
    });

    await t.step("is the administrator's alone", async () => {
      const asHelen = await testCtx.server.createShellClient({ username: 'helen', password: 'secret1' });
      try {
        await testCommands(asHelen).shouldFail(`user-set-person helen ${ola}`);
      } finally {
        asHelen.close();
      }
      assertEquals(await whoami('helen'), helen);
    });

    await t.step('--none takes the link away and keeps the person', async () => {
      await cmd.shouldSucceed('user set-person helen --none');
      assertEquals(await whoami('helen'), undefined);
      await cmd.shouldSucceed(`test -e ${helen}`);
      await cmd.shouldSucceed('user-set-person helen --none');
    });
  } finally {
    client.close();
    await testCtx.teardown();
  }
});
