import type { PersonListEntry } from '@archive/people/api';
import { CardLookProvider, KindIcon, Shelf } from '@ein/ui/components';
import { useCommand } from '@ein/ui/hooks';
import { PersonCard } from '../people/components/PersonCard.tsx';

const LIMIT = 24;

/**
 * The reader's close family, then others with a portrait by name, as a shelf: the People page's
 * order, in the Search landing's People section (`archive.explore-people`, a `search.explore`
 * panel). Nothing while there are neither.
 */
export default function ExplorePeople() {
  const { data, loading } = useCommand<PersonListEntry[]>('person-list --sort family');
  const people = data?.filter((person) => person.relation || person.cover).slice(0, LIMIT) ?? (loading ? undefined : []);
  return (
    <CardLookProvider aspect={4 / 5}>
      <Shelf title='People' total={data?.length} href='/people' icon={<KindIcon kind='person' />} items={people} itemKey={(person) => person.id}>
        {(person) => <PersonCard person={person} />}
      </Shelf>
    </CardLookProvider>
  );
}
