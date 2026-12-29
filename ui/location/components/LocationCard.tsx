import { EntityCard, picturesIn, TablerIcon } from '@ein/ui/components';
import { countOf } from '@ein/ui/lib';
import { LOCATIONS_ROOT } from '@archive/paths';
import type { LocationEntry } from '@archive/location/api';
import { areaLine } from '../lib/area.ts';
import { StaticMap } from './StaticMap.tsx';

export const locationRoute = (location: Pick<LocationEntry, 'id'>): string => `/locations/${encodeURIComponent(location.id)}`;

/** Whether a location's card has a picture to show: a photo chosen for it, or the map around it. */
export const hasLocationPicture = (location: LocationEntry): boolean => Boolean(location.cover) || location.lat !== undefined;

/**
 * A location's card: its photo, else the map around it, which the pointer flips through the pictures
 * taken there from, with its name, the part of town and how many pictures there are. The map's
 * credit is the page's to show (`MapCredit`).
 */
export function LocationCard({ location }: { location: LocationEntry }) {
  const address = (location.displayName ?? location.address)?.replace(/\s*\n\s*/g, ', ');
  const area = areaLine(location, Boolean(location.pictures));
  return (
    <EntityCard
      title={location.name}
      href={locationRoute(location)}
      kind='location'
      cover={location.cover}
      coverArt={location.lat !== undefined && location.lng !== undefined ? <StaticMap lat={location.lat} lng={location.lng} credit={false} /> : undefined}
      icon={<TablerIcon name='map-pin-off' size={40} stroke={1} />}
      flip={location.pictures === 0 ? undefined : () => picturesIn('--subject', `${LOCATIONS_ROOT}/${location.id}`)}
      description={area ?? (location.pictures ? countOf(location.pictures, 'picture', 'pictures') : undefined)}
      count={area ? location.pictures : undefined}
      hoverText={address && address !== location.name ? `${location.name}\n${address}` : location.name}
    />
  );
}
