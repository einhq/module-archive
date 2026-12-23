/** What `health` says of the pictures' street addresses while many wait for the public Nominatim. */

import type { HealthCheck } from '@ein/client';
import { isPublicNominatim, PUBLIC_STEADY_PER_HOUR, type publicNominatimState } from '@archive/location/geocode';

/** The documentation's section on running a Nominatim server beside EiN. */
const OWN_SERVER_DOCS = '/docs/archive/places#look-addresses-up-on-a-server-of-your-own';

/** Fewer lookups than this are done within the hour, and nothing to tell anyone about. */
const LONG_BACKLOG = PUBLIC_STEADY_PER_HOUR;

/** How long `left` lookups take at the public server's steady rate, in words. */
const howLong = (left: number): string => {
  const hours = Math.ceil(left / PUBLIC_STEADY_PER_HOUR);
  return hours < 48 ? `${hours} hours` : `${Math.round(hours / 24)} days`;
};

type LookupsWaiting = {
  /** Pictures whose street address is not looked up yet. Those of one place share a lookup, so at most this many are left. */
  left: number;
  servers: string[];
  state: ReturnType<typeof publicNominatimState>;
};

/** One warning while a long backlog waits for the public server, and nothing otherwise. */
export const lookupChecks = ({ left, servers, state }: LookupsWaiting): HealthCheck[] => {
  if (left <= LONG_BACKLOG || !servers.some(isPublicNominatim) || (!state.steady && state.blockedUntil === undefined)) return [];
  const pace = state.blockedUntil === undefined
    ? `allows four a minute, so they can take up to ${howLong(left)}`
    : `has blocked this installation for asking too much, and is asked again after ${new Date(state.blockedUntil).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
  const own = servers.length > 1 ? 'A server of your own with a larger map' : 'A server of your own';
  return [{
    name: 'address lookups',
    state: 'warn',
    reason: `${left.toLocaleString('en')} pictures wait for their street address. OpenStreetMap's public server ${pace}. ${own} has no such limit.`,
    docs: OWN_SERVER_DOCS,
  }];
};
