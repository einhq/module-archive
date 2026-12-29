import type { LocationEntry } from '@archive/location/api';

type Addressed = Pick<LocationEntry, 'name' | 'address' | 'displayName' | 'city'>;

/** The parts of an address that are names: no house number, and none for a postal code. */
const partsOf = (address: string): string[] =>
  address.split(/\s*[,\n]\s*/).map((part) => part.replace(/^\d{3} ?\d{2} /, '').trim()).filter((part) => part !== '' && !/^[\d\s-]+\p{L}?$/u.test(part));

/**
 * The part of town and the town a location is in, as much of either as is known and its name does
 * not say already. The geocoder's address (`displayName`) goes from the street outwards and past the
 * town; one written by hand ends with it.
 */
export const areaOf = ({ name, address, displayName, city }: Addressed): { part?: string; town?: string } => {
  const own = name.toLocaleLowerCase();
  const said = (part: string) => own.includes(part.toLocaleLowerCase()) || part.toLocaleLowerCase().includes(own);
  if (!displayName) return { town: partsOf(address ?? '').filter((part) => !said(part)).at(-1) };
  const parts = partsOf(displayName);
  const at = city ? parts.indexOf(city) : -1;
  return { part: parts.slice(0, at < 0 ? 1 : at).find((part) => !said(part)), town: city && !said(city) ? city : undefined };
};

/** A line of it for a card: the town is left out where it would leave no room for `beside`. */
export const areaLine = (location: Addressed, beside = false): string | undefined => {
  const { part, town } = areaOf(location);
  const both = [part, town].filter(Boolean).join(', ');
  return (beside && part && both.length > 20 ? part : both) || undefined;
};
