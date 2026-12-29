import {
  BrowseHeading,
  BrowsePage,
  type BrowseView,
  CardGrid,
  EmptyState,
  HeaderChoice,
  HeaderChoices,
  HeaderStats,
  ListFilterInput,
  NameList,
  PageLoader,
  Shelf,
  TablerIcon,
} from '@ein/ui/components';
import { Button, Text } from '@mantine/core';
import { mayWrite, openDialog } from '@ein/ui/signals';
import { compareNames, countOf, initialOf, matchesText } from '@ein/ui/lib';
import { usePersistedState, useUrlParam } from '@ein/ui/hooks';
import { useMemo, useState } from 'react';
import { hasLocationPicture, LocationCard, locationRoute } from '../components/LocationCard.tsx';
import { MapCredit } from '../components/StaticMap.tsx';
import { type LocationEntry, useLocations } from '../hooks/useLocations.ts';
import { areaOf } from '../lib/area.ts';

type Scope = 'all' | 'unplaced';
type LocationSort = 'name' | 'name-desc' | 'pictures';

const MOST_PHOTOGRAPHED = 16;
const TOWNS = 5;

const byName = (a: LocationEntry, b: LocationEntry) => compareNames(a.name, b.name);
const byPictures = (a: LocationEntry, b: LocationEntry) => (b.pictures ?? 0) - (a.pictures ?? 0) || byName(a, b);
const compareBy: Record<LocationSort, (a: LocationEntry, b: LocationEntry) => number> = {
  name: byName,
  'name-desc': (a, b) => byName(b, a),
  pictures: byPictures,
};

const keyOf = (location: LocationEntry) => location.id;
const card = (location: LocationEntry) => <LocationCard location={location} />;
const suggestions = ({ candidateCount }: LocationEntry) => candidateCount > 0 && <Text span inherit c='yellow'>{countOf(candidateCount, 'suggestion', 'suggestions')}</Text>;

export const handle = { fullBleed: true };

export default function LocationsPage() {
  const [search, setSearch] = useUrlParam('q');
  const [scope, setScope] = useState<Scope>('all');
  const [sortBy, setSortBy] = usePersistedState<LocationSort>('locations.list.sort', 'name');
  const { locations, loading, error } = useLocations(undefined, { count: true });

  const unplaced = locations.filter((location) => location.lat === undefined);
  const shown = useMemo(
    () =>
      locations
        .filter((location) => (scope === 'all' || location.lat === undefined) && matchesText([location.name, location.address], search))
        .toSorted(compareBy[sortBy]),
    [locations, scope, search, sortBy],
  );

  const body = (view: BrowseView) => {
    if (error) return <Text c='red' ta='center' py='xl'>{error.message}</Text>;
    if (loading) return view === 'start' ? <Shelf title='Most photographed' items={undefined} itemKey={keyOf}>{card}</Shelf> : <PageLoader label='Loading locations…' />;
    if (locations.length === 0) {
      return (
        <EmptyState title='No locations yet' actions={mayWrite.value && <Button variant='light' onClick={() => openDialog('/locations/new')}>New location</Button>}>
          Homes, churches, summer houses: locations where people lived or pictures were taken.
        </EmptyState>
      );
    }
    if (view === 'start') return <LocationShelves locations={locations} />;
    if (shown.length === 0) return <Text c='dimmed' ta='center' py='xl'>No locations found matching "{search}"</Text>;
    if (view === 'cards') return <LocationCards locations={shown} />;
    return (
      <NameList
        items={shown}
        itemKey={keyOf}
        line={(location) => ({
          name: location.name,
          href: locationRoute(location),
          fact: areaOf(location).town ?? suggestions(location),
          count: location.pictures,
          cover: location.cover,
        })}
        group={sortBy === 'pictures' ? undefined : (location) => initialOf(location.name)}
        column={290}
      />
    );
  };

  return (
    <BrowsePage
      title='Locations'
      pattern='location'
      meta={<HeaderStats items={loading ? undefined : [countOf(locations.length, 'location', 'locations')]} />}
      narrowed={Boolean(search) || scope === 'unplaced'}
      startOnly={!loading && locations.length === 0}
      input={<ListFilterInput value={search} onChange={setSearch} what='locations' />}
      choices={
        <HeaderChoices>
          {unplaced.length > 0 && (
            <HeaderChoice
              label='Show'
              variant='segmented'
              value={scope}
              onChange={(next) => setScope(next as Scope)}
              options={[
                { label: `All (${locations.length})`, value: 'all', icon: <TablerIcon name='map-pins' size={18} /> },
                { label: `Needs location (${unplaced.length})`, value: 'unplaced', icon: <TablerIcon name='map-pin-question' size={18} /> },
              ]}
            />
          )}
          <HeaderChoice
            label='Sort'
            value={sortBy}
            onChange={(value) => setSortBy(value as LocationSort)}
            options={[
              { value: 'name', label: 'Name (A-Z)', icon: <TablerIcon name='sort-ascending-letters' size={18} /> },
              { value: 'name-desc', label: 'Name (Z-A)', icon: <TablerIcon name='sort-descending-letters' size={18} /> },
              { value: 'pictures', label: 'Most photos first', icon: <TablerIcon name='sort-descending-numbers' size={18} /> },
            ]}
          />
        </HeaderChoices>
      }
    >
      {body}
    </BrowsePage>
  );
}

/** The locations with something to show, by how many pictures were taken there and by town; the others where there are none. */
function LocationShelves({ locations }: { locations: readonly LocationEntry[] }) {
  const pictured = locations.filter(hasLocationPicture).toSorted(byPictures);
  if (pictured.length === 0) return <LocationCards locations={locations} />;
  const towns = [...Map.groupBy(pictured.filter((location) => location.city), (location) => location.city!)]
    .toSorted(([a, of], [b, others]) => others.length - of.length || compareNames(a, b))
    .slice(0, TOWNS);
  return (
    <>
      <Shelf title='Most photographed' items={pictured.filter((location) => location.pictures).slice(0, MOST_PHOTOGRAPHED)} itemKey={keyOf}>{card}</Shelf>
      <Shelf title='With a photo of its own' items={pictured.filter((location) => location.cover)} itemKey={keyOf}>{card}</Shelf>
      {towns.map(([town, of]) => <Shelf key={town} title={town} total={of.length} items={of} itemKey={keyOf}>{card}</Shelf>)}
      <MapCredit />
    </>
  );
}

/** A card for every location with a photo or a place on the map, and the others by name under them. */
function LocationCards({ locations }: { locations: readonly LocationEntry[] }) {
  const pictured = locations.filter(hasLocationPicture);
  const others = locations.filter((location) => !hasLocationPicture(location));
  return (
    <>
      {pictured.length > 0 && <CardGrid items={pictured} itemKey={keyOf}>{card}</CardGrid>}
      {others.length > 0 && (
        <>
          <BrowseHeading total={others.length}>Nothing to show yet</BrowseHeading>
          <NameList
            items={others}
            itemKey={keyOf}
            line={(location) => ({ name: location.name, href: locationRoute(location), fact: suggestions(location), count: location.pictures })}
            column={290}
          />
        </>
      )}
      {pictured.length > 0 && <MapCredit />}
    </>
  );
}
