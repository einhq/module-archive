/**
 * The `geocoder` service on a booted archive whose address lookups go to a server of its own first
 * and to the public one after it: pictures from abroad that wait for the public server hold up none
 * that the own server can answer, and get their address once the public one answers.
 */

import { ALBUMS_ROOT } from '@archive/paths';
import { PUBLIC_NOMINATIM } from '@archive/location/geocode';
import { assertEquals } from '@std/assert';
import { ADMIN_ACCESS, createTestContext, PATIENCE_MS, testCommands } from '@ein/testing';

/** North of this the own server has no map. */
const ABROAD = 60;

/** More pictures than the service looks up at once. */
const PICTURES = 6;

async function waitFor(predicate: () => Promise<boolean>, what: string): Promise<void> {
  const start = Date.now();
  while (!(await predicate())) {
    if (Date.now() - start > PATIENCE_MS) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

Deno.test({ name: 'geocoder', sanitizeResources: false, sanitizeOps: false }, async (t) => {
  const own = Deno.serve({ hostname: '127.0.0.1', port: 0, onListen: () => {} }, (request) => {
    const abroad = Number(new URL(request.url).searchParams.get('lat')) >= ABROAD;
    return Response.json(abroad ? { error: 'Unable to geocode' } : { address: { road: 'Exempelgatan', country: 'Sverige' } });
  });

  // The public server answers nobody until it is let to.
  const publicAnswers = Promise.withResolvers<void>();
  let publicAsked = 0;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.origin !== PUBLIC_NOMINATIM) return await realFetch(input, init);
    publicAsked++;
    await publicAnswers.promise;
    return Response.json({ address: { road: 'Via Esempio', country: 'Italia' } });
  };

  const testCtx = createTestContext({
    modules: ['archive'],
    boot: true,
    env: { CFG_NOMINATIM_URL: `http://127.0.0.1:${own.addr.port} ${PUBLIC_NOMINATIM}` },
  });
  try {
    const { vfs } = await testCtx.setup();
    const cmd = testCommands(await testCtx.server.createShellClient());
    // The bridge would start a lookup as the node is made, before it has its point.
    await cmd.shouldSucceed('service-stop archive-bridge');
    const FILES = `${ALBUMS_ROOT}/trip/files`;
    const names = (prefix: string) => Array.from({ length: PICTURES }, (_, i) => `${prefix}${i}`);
    /** A picture with its point, whose lookup starts once the point is written. */
    const picture = async (name: string, lat: number) => {
      const position = `${FILES}/${name}/position`;
      await cmd.shouldSucceed(`mknode -p -t file ${FILES}/${name} && mknode -t position ${position}`);
      await cmd.shouldSucceed(`position-set ${position} --lat=${lat} --lng=12.5 && pipeline-start media-geocode ${position}`);
    };
    const roadsOf = (pictures: string[]) =>
      Promise.all(pictures.map(async (name) => (await vfs.get<{ road?: string }>(ADMIN_ACCESS, `${FILES}/${name}/position`)).attrs.road));
    const everyRoad = async (pictures: string[], road: string) => (await roadsOf(pictures)).every((each) => each === road);

    await t.step('pictures at home get their address while those from abroad wait for the public server', async () => {
      for (const [i, name] of names('abroad').entries()) await picture(name, ABROAD + i);
      await waitFor(() => Promise.resolve(publicAsked > 0), 'the public server to be asked');

      for (const [i, name] of names('home').entries()) await picture(name, 50 + i);
      await waitFor(() => everyRoad(names('home'), 'Exempelgatan'), 'the addresses at home');
      assertEquals(await roadsOf(names('abroad')), names('abroad').map(() => undefined));
    });

    await t.step('those from abroad get theirs once it answers', async () => {
      publicAnswers.resolve();
      await waitFor(() => everyRoad(names('abroad'), 'Via Esempio'), 'the addresses abroad');
      assertEquals(publicAsked, PICTURES);
    });
  } finally {
    publicAnswers.resolve();
    await testCtx.teardown();
    globalThis.fetch = realFetch;
    await own.shutdown();
  }
});
