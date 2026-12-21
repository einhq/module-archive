import {
  BrowseEntityCard,
  CardGrid,
  EmptyState,
  EntityDetailHeader,
  HeaderChoice,
  HeaderFilterBar,
  HeaderStats,
  lifeSpan,
  ListFilterInput,
  PageLoader,
  TablerIcon,
} from '@ein/ui/components';
import { PEOPLE_ROOT } from '@archive/paths';
import { ActionIcon, Box, Button, Indicator, Stack, Text, Title } from '@mantine/core';
import { countOf, matchesText } from '@ein/ui/lib';
import type { PersonListEntry } from '@archive/people/api';
import { useUnknownPeople } from '../hooks/useUnknownPeople.ts';
import { useCommand, usePersistedState, useUrlParam } from '@ein/ui/hooks';
import { useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { mayWrite, openDialog } from '@ein/ui/signals';

/** "39K" rather than "38982": the badge sits on a 44px icon button. */
const COMPACT_COUNT = new Intl.NumberFormat(undefined, { notation: 'compact' });

export const handle = { fullBleed: true };

/** Under a person's name: what they are to the reader and when they lived, or their full name when neither is known. */
const describe = (person: PersonListEntry): string | undefined => {
  const relation = person.relation && person.relation[0].toUpperCase() + person.relation.slice(1);
  return [relation, lifeSpan(person)].filter(Boolean).join(' · ') || (person.fullname !== person.name ? person.fullname : undefined);
};

export default function PeoplePage() {
  const navigate = useNavigate();
  const [search, setSearch] = useUrlParam('q');
  const [sortBy, setSortBy] = usePersistedState<'family' | 'name' | 'name-desc'>('people.list.order', 'family');
  // The reader's close family first, then everyone else by name; all by name for a reader with none.
  const { data, loading } = useCommand<PersonListEntry[]>('person-list --sort family');
  const people = useMemo(() => data ?? [], [data]);
  const hasFamily = people.some((person) => person.relation);
  const order = sortBy === 'family' && !hasFamily ? 'name' : sortBy;
  // Only the count matters here, so skip the crops.
  const { total: unidentified } = useUnknownPeople({ faces: 0, pageSize: 0 });

  const filteredPeople = useMemo(() => {
    const filtered = people.filter((person) => matchesText([person.name, person.fullname], search));
    if (order === 'family') return filtered;
    // A placeholder name (`? Surname`, known only from a family record) goes after the real names.
    const byName = (a: PersonListEntry, b: PersonListEntry) => Number(a.name.startsWith('?')) - Number(b.name.startsWith('?')) || a.name.localeCompare(b.name);
    return filtered.toSorted((a, b) => (order === 'name-desc' ? byName(b, a) : byName(a, b)));
  }, [people, search, order]);

  const family = order === 'family' ? filteredPeople.filter((person) => person.relation) : [];
  const others = order === 'family' ? filteredPeople.filter((person) => !person.relation) : filteredPeople;
  const grid = (items: PersonListEntry[]) => (
    <CardGrid items={items} itemKey={(person) => person.id} textParts={(person) => ({ description: Boolean(describe(person)) })}>
      {(person) => (
        <BrowseEntityCard
          title={person.name}
          description={describe(person)}
          coverPath={`${PEOPLE_ROOT}/${person.id}`}
          kind='person'
          onClick={() => navigate(`/people/${encodeURIComponent(person.id)}`)}
        />
      )}
    </CardGrid>
  );

  return (
    <Box>
      <EntityDetailHeader
        title='People'
        pattern='person'
        meta={!loading && <HeaderStats items={[countOf(people.length, 'person', 'people')]} />}
        flowContent
        controls={
          <HeaderFilterBar input={<ListFilterInput value={search} onChange={setSearch} what='people' />}>
            {unidentified > 0 && (
              <>
                <Button
                  className='mrx-header-wide'
                  variant='light'
                  leftSection={<TablerIcon name='user-question' size={16} />}
                  onClick={() => navigate('/people/unknown')}
                >
                  {unidentified} unidentified
                </Button>
                <Indicator className='mrx-header-narrow' label={COMPACT_COUNT.format(unidentified)} size={16} offset={4}>
                  <ActionIcon variant='light' size='lg' aria-label={`${unidentified} unidentified`} onClick={() => navigate('/people/unknown')}>
                    <TablerIcon name='user-question' size={18} />
                  </ActionIcon>
                </Indicator>
              </>
            )}
            <HeaderChoice
              label='Sort'
              value={order}
              onChange={(value) => setSortBy(value === 'name' || value === 'name-desc' ? value : 'family')}
              options={[
                ...(hasFamily ? [{ value: 'family', label: 'Family first', icon: <TablerIcon name='users-group' size={18} /> }] : []),
                { value: 'name', label: 'Name (A-Z)', icon: <TablerIcon name='sort-ascending-letters' size={18} /> },
                { value: 'name-desc', label: 'Name (Z-A)', icon: <TablerIcon name='sort-descending-letters' size={18} /> },
              ]}
            />
          </HeaderFilterBar>
        }
      />

      <Box px='md' py='lg'>
        <Stack gap='lg'>
          {loading ? <PageLoader label='Loading people…' /> : (
            <>
              {family.length > 0 && (
                <>
                  <Title order={2} size='h4'>Your family</Title>
                  {grid(family)}
                </>
              )}
              {family.length > 0 && others.length > 0 && <Title order={2} size='h4'>Everyone else</Title>}
              {others.length > 0 && grid(others)}

              {people.length === 0 && (
                <EmptyState
                  title='No people yet'
                  actions={mayWrite.value && (
                    <Button
                      variant='light'
                      onClick={() => openDialog('/people/new')}
                    >
                      New person
                    </Button>
                  )}
                >
                  Face recognition finds people in the pictures; name them under Unidentified, or add someone here.
                </EmptyState>
              )}
              {people.length > 0 && filteredPeople.length === 0 && (
                <Box ta='center' py='xl'>
                  <Text c='dimmed'>No people found matching "{search}"</Text>
                </Box>
              )}
            </>
          )}
        </Stack>
      </Box>
    </Box>
  );
}
