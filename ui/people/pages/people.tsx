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
import { compareNames, countOf, dateTimeFormat, initialOf, matchesText } from '@ein/ui/lib';
import type { PersonListEntry } from '@archive/people/api';
import { useUnknownPeople } from '../hooks/useUnknownPeople.ts';
import { useCommand, useLazyCommand, useLocalDay, usePersistedState, useUrlParam } from '@ein/ui/hooks';
import { useMemo } from 'react';
import { mayWrite, openDialog } from '@ein/ui/signals';
import { UNIDENTIFIED_TAB, UnknownPeople, UnknownPeopleChoices } from '../components/UnknownPeople.tsx';
import { PersonCard, personFacts, personRoute } from '../components/PersonCard.tsx';
import { type Birthday, comingBirthdays, generations } from '../lib/people-shelves.ts';

type PeopleOrder = 'family' | 'name' | 'name-desc';

/** Whether a name stands in for one nobody knows: `? Surname`, someone known only from a family record. */
const isPlaceholder = (person: PersonListEntry) => person.name.startsWith('?');

/** By name, the placeholders after the real names in either order. */
const byName = (descending = false) => (a: PersonListEntry, b: PersonListEntry) =>
  Number(isPlaceholder(a)) - Number(isPlaceholder(b)) || (descending ? compareNames(b.name, a.name) : compareNames(a.name, b.name));

const FAMILY = 'Family';
const initial = (person: PersonListEntry) => isPlaceholder(person) ? '?' : initialOf(person.name);
const familyOrInitial = (person: PersonListEntry) => person.relation ? FAMILY : initial(person);

const keyOf = (person: PersonListEntry) => person.id;
const card = (person: PersonListEntry) => <PersonCard person={person} />;
const line = (person: PersonListEntry) => ({ name: person.name, href: personRoute(person), fact: personFacts(person), cover: person.cover });

export const handle = { fullBleed: true };

export default function PeoplePage() {
  const [tab] = useUrlParam('tab');
  const [search, setSearch] = useUrlParam('q');
  const [sortBy, setSortBy] = usePersistedState<PeopleOrder>('people.list.order', 'family');
  // The reader's close family first, then everyone else by name; all by name for a reader with none.
  const { data, loading: reading, error, refetch } = useCommand<PersonListEntry[]>('person-list --sort family');
  // Read again after a change, the people stay as they were until the answer is in.
  const loading = reading && !data;
  const people = useMemo(() => data ?? [], [data]);
  const hasFamily = people.some((person) => person.relation);
  const order = sortBy === 'family' && !hasFamily ? 'name' : sortBy;
  // Only the count matters here, so skip the crops.
  const { total: unidentified, refetch: recount } = useUnknownPeople({ faces: 0, pageSize: 0 });

  // Someone named or folded in there is another count, and maybe another person on the other tabs.
  const recountAll = () => {
    recount();
    refetch();
  };

  const shown = useMemo(() => {
    const matching = people.filter((person) => matchesText([person.name, person.fullname, person.birthname], search));
    return order === 'family' ? matching : matching.toSorted(byName(order === 'name-desc'));
  }, [people, search, order]);

  const body = (view: BrowseView) => {
    if (error) return <Text c='red' ta='center' py='xl'>{error.message}</Text>;
    if (loading) return view === 'start' ? <Shelf title='People' items={undefined} itemKey={keyOf}>{card}</Shelf> : <PageLoader label='Loading people…' />;
    if (people.length === 0) {
      return (
        <EmptyState title='No people yet' actions={mayWrite.value && <Button variant='light' onClick={() => openDialog('/people/new')}>New person</Button>}>
          Face recognition finds people in the pictures; name them under Unidentified, or add someone here.
        </EmptyState>
      );
    }
    if (view === 'start') return <PeopleShelves people={people} />;
    if (shown.length === 0) return <Text c='dimmed' ta='center' py='xl'>No people found matching "{search}"</Text>;
    if (view === 'cards') return <PeopleCards people={shown} familyFirst={order === 'family'} />;
    return (
      <NameList
        items={shown}
        itemKey={keyOf}
        line={line}
        group={order === 'family' ? familyOrInitial : initial}
        column={238}
        wideGroup={{ group: FAMILY, column: 330 }}
      />
    );
  };

  return (
    <BrowsePage
      title='People'
      pattern='person'
      meta={
        <HeaderStats items={loading ? undefined : [countOf(people.length, 'person', 'people'), unidentified > 0 && countOf(unidentified, 'unidentified', 'unidentified')]} />
      }
      narrowed={Boolean(search)}
      startOnly={!loading && people.length === 0}
      extraTabs={unidentified > 0 || tab === UNIDENTIFIED_TAB
        ? [{ value: UNIDENTIFIED_TAB, label: 'Unidentified', icon: 'user-question', choices: <UnknownPeopleChoices />, content: <UnknownPeople onCount={recountAll} /> }]
        : []}
      look={{ aspect: 4 / 5 }}
      input={<ListFilterInput value={search} onChange={setSearch} what='people' />}
      choices={
        <HeaderChoices>
          <HeaderChoice
            label='Sort'
            value={order}
            onChange={(value) => setSortBy(value as PeopleOrder)}
            options={[
              ...(hasFamily ? [{ value: 'family', label: 'Family first', icon: <TablerIcon name='users-group' size={18} /> }] : []),
              { value: 'name', label: 'Name (A-Z)', icon: <TablerIcon name='sort-ascending-letters' size={18} /> },
              { value: 'name-desc', label: 'Name (Z-A)', icon: <TablerIcon name='sort-descending-letters' size={18} /> },
            ]}
          />
        </HeaderChoices>
      }
    >
      {body}
    </BrowsePage>
  );
}

/** When a birthday falls, as a person says it, and what they turn. */
const birthdayFacts = ({ date, daysAway, years }: Birthday): string => {
  const day = daysAway === 0 ? 'Today' : daysAway === 1 ? 'Tomorrow' : dateTimeFormat({ day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(date));
  return `${day}, turns ${years}`;
};

/** The reader's family, the birthdays coming up, who is in most pictures, and the others by when they were born; everyone where there is nobody for any of them. */
function PeopleShelves({ people }: { people: readonly PersonListEntry[] }) {
  const today = useLocalDay();
  const family = people.filter((person) => person.relation);
  const birthdays = useMemo(() => comingBirthdays(people, today), [people, today]);
  const born = useMemo(() => generations(people), [people]);
  // Counting everyone's pictures takes a while, so it is asked for when its shelf is near.
  const { data, ask } = useLazyCommand<PersonListEntry[]>('person-list --sort count --min 1 --limit 16');
  const pictured = data === null ? [] : data;
  if (family.length + birthdays.length + born.length + (pictured?.length ?? 1) === 0) return <PeopleCards people={people} familyFirst={false} />;

  return (
    <>
      <Shelf title='Your family' items={family} itemKey={keyOf}>{card}</Shelf>
      <Shelf title='Birthdays coming up' items={birthdays} itemKey={({ person }) => person.id}>
        {(birthday) => <PersonCard person={birthday.person} facts={birthdayFacts(birthday)} />}
      </Shelf>
      <Shelf title='Most pictured' items={pictured} itemKey={keyOf} onNear={ask}>{card}</Shelf>
      {born.map(({ title, people, total }) => (
        <Shelf key={title} title={title} total={total > people.length ? total : undefined} items={people} itemKey={keyOf}>
          {card}
        </Shelf>
      ))}
    </>
  );
}

/** A card for everyone with a portrait, the reader's family apart when it comes first, and the others by name under them. */
function PeopleCards({ people, familyFirst }: { people: readonly PersonListEntry[]; familyFirst: boolean }) {
  const pictured = people.filter((person) => person.cover);
  const others = people.filter((person) => !person.cover);
  const family = familyFirst ? pictured.filter((person) => person.relation) : [];
  const rest = familyFirst ? pictured.filter((person) => !person.relation) : pictured;
  const grid = (people: readonly PersonListEntry[]) => <CardGrid items={people} itemKey={keyOf}>{card}</CardGrid>;
  return (
    <>
      {family.length > 0 && (
        <>
          <BrowseHeading>Your family</BrowseHeading>
          {grid(family)}
          {rest.length > 0 && <BrowseHeading total={rest.length}>Everyone else</BrowseHeading>}
        </>
      )}
      {rest.length > 0 && grid(rest)}
      {others.length > 0 && (
        <>
          <BrowseHeading total={others.length}>Without a portrait</BrowseHeading>
          <NameList items={others} itemKey={keyOf} line={line} column={238} />
        </>
      )}
    </>
  );
}
