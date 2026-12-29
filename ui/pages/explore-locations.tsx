import type { LocationEntry } from '@archive/location/api';
import { KindIcon, Shelf } from '@ein/ui/components';
import { useCommand } from '@ein/ui/hooks';
import { hasLocationPicture, LocationCard } from '../location/components/LocationCard.tsx';
import { MapCredit } from '../location/components/StaticMap.tsx';

/** How many locations the shelf offers. */
const LIMIT = 16;

/**
 * The locations most pictures were taken at, each its photo or the map around it: the Search
 * landing's Locations section (`archive.explore-locations`). Nothing while none has either.
 */
export default function ExploreLocations() {
  const { data, loading } = useCommand<LocationEntry[]>('location-list --count');
  const locations = data?.filter(hasLocationPicture)
    .toSorted((a, b) => (b.pictures ?? 0) - (a.pictures ?? 0) || a.name.localeCompare(b.name))
    .slice(0, LIMIT) ?? (loading ? undefined : []);
  return (
    <>
      <Shelf title='Locations' total={data?.length} href='/locations' icon={<KindIcon kind='location' />} items={locations} itemKey={(location) => location.id}>
        {(location) => <LocationCard location={location} />}
      </Shelf>
      {locations && locations.length > 0 && <MapCredit />}
    </>
  );
}
