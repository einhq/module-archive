/**
 * What `health` says of the pictures' street addresses: one warning while a long backlog waits for
 * the public Nominatim, with how many and how long, and nothing otherwise. And that the lookups run
 * in the worker of the service that answers it, not inside the pipeline engine.
 */

import { assertEquals, assertStringIncludes } from '@std/assert';
import { parse as parseYaml } from '@std/yaml';
import type { HealthCheck } from '@ein/client';
import { createTestContext } from '@ein/testing';
import { PUBLIC_NOMINATIM } from '@archive/location/geocode';
import { lookupChecks } from '@archive/location/geocode-status';

const moduleRoot = new URL('../../', import.meta.url);
const OWN = 'http://nominatim:8080';
const reasons = (checks: HealthCheck[]) => checks.map((check) => check.reason);

Deno.test('a long backlog at the public server is a warning that points at a server of your own', () => {
  const [check, ...rest] = lookupChecks({ left: 12_000, servers: [PUBLIC_NOMINATIM], state: { steady: true } });
  assertEquals(rest, []);
  assertEquals(check, {
    name: 'address lookups',
    state: 'warn',
    reason:
      "12,000 pictures wait for their street address. OpenStreetMap's public server allows four a minute, so they can take up to 2 days. A server of your own has no such limit.",
    docs: '/docs/archive/places#look-addresses-up-on-a-server-of-your-own',
  });
  assertStringIncludes(
    reasons(lookupChecks({ left: 700, servers: [OWN, PUBLIC_NOMINATIM], state: { steady: true } }))[0],
    'up to 3 hours. A server of your own with a larger map',
  );
});

Deno.test('a block is said instead of the rate', () => {
  const blockedUntil = Date.UTC(2026, 0, 2, 18, 30);
  assertStringIncludes(
    reasons(lookupChecks({ left: 700, servers: [PUBLIC_NOMINATIM], state: { steady: false, blockedUntil } }))[0],
    'has blocked this installation for asking too much, and is asked again after 2026-01-02 18:30 UTC.',
  );
});

Deno.test('nothing is said of a short backlog, of a burst, or without the public server', () => {
  assertEquals(lookupChecks({ left: 200, servers: [PUBLIC_NOMINATIM], state: { steady: true } }), []);
  assertEquals(lookupChecks({ left: 700, servers: [PUBLIC_NOMINATIM], state: { steady: false } }), []);
  assertEquals(lookupChecks({ left: 700, servers: [OWN], state: { steady: true } }), []);
});

Deno.test('the geocoder service takes the kinds the lookups queue under, and answers this check', async () => {
  const read = (path: string) => Deno.readTextFile(new URL(path, moduleRoot));
  const worker = await read('services/geocoder/start.sh');
  for (const [file, step] of [['media-geocode', 'own'], ['media-geocode', 'geocode'], ['track-trips', 'places']]) {
    const definition = parseYaml(await read(`pipelines/${file}.yaml`)) as { steps: Record<string, { pool: string; kind: string }> };
    const { pool, kind } = definition.steps[step];
    assertStringIncludes(worker, `/${pool}"`);
    assertStringIncludes(worker, `--kind ${kind} `);
  }
  assertEquals(JSON.parse(await read('services/geocoder/config.json')).checkCommand, 'geocode-status');
});

const testCtx = createTestContext({ modules: ['archive'] });

Deno.test({ name: 'geocode-status answers no checks while nothing waits', sanitizeResources: false, sanitizeOps: false }, async () => {
  await testCtx.setup();
  try {
    const client = await testCtx.server.createShellClient();
    assertEquals(await client.execJson<HealthCheck[]>('geocode-status'), []);
  } finally {
    await testCtx.teardown();
  }
});
