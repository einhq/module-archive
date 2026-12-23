/**
 * A block by the public Nominatim instance. It holds for the whole process, so this test has a file,
 * and with it a process state, of its own.
 */

import { assertEquals, assertRejects } from '@std/assert';
import { nominatimFetch, NominatimUnavailableError, PUBLIC_NOMINATIM } from '@archive/location/geocode';

/** The public instance's two endpoints, which share its limit. */
const PUBLIC_SEARCH = `${PUBLIC_NOMINATIM}/search`;
const PUBLIC_REVERSE = `${PUBLIC_NOMINATIM}/reverse`;

Deno.test('a 403 from the public instance blocks every later call without a request', async () => {
  const realFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = () => {
    calls++;
    return Promise.resolve(new Response('Access blocked', { status: 403 }));
  };
  const blocked = () => assertRejects(() => nominatimFetch(new URL(PUBLIC_REVERSE)), NominatimUnavailableError, 'nominatim has blocked this installation (403)');
  try {
    // The second waits for its turn while the first is refused, and goes nowhere either.
    // A turn is a second away: a timer due before it goes first, however late both run.
    let waited = false;
    const beforeTurn = setTimeout(() => waited = true, 900);
    await Promise.all([blocked(), blocked()]);
    assertEquals(calls, 1);
    clearTimeout(beforeTurn);
    assertEquals(waited, false, 'a caller waited out its turn at a server that is not asked');
    // Held: neither a retry nor another caller reaches the service, and the search endpoint is the same host.
    await blocked();
    await nominatimFetch(new URL(PUBLIC_SEARCH)).catch(() => {});
    assertEquals(calls, 1);
  } finally {
    globalThis.fetch = realFetch;
  }
});
