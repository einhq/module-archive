import { type CardPicture, EntityCard, lifeSpan } from '@ein/ui/components';
import { shq } from '@ein/ui/lib';
import { execCommand } from '@ein/ui/signals';
import type { FaceListResult, PersonListEntry } from '@archive/people/api';

/** What someone is to the reader and when they lived, or their full name when neither is known. */
export const personFacts = (person: PersonListEntry): string | undefined => {
  const relation = person.relation && person.relation[0].toLocaleUpperCase() + person.relation.slice(1);
  return [relation, lifeSpan(person)].filter(Boolean).join(', ') || (person.fullname !== person.name ? person.fullname : undefined);
};

export const personRoute = (person: Pick<PersonListEntry, 'id'>): string => `/people/${encodeURIComponent(person.id)}`;

/** Their face from the first picture of them to the last, each with its year. */
const facesOf = async (path: string): Promise<CardPicture[]> => {
  const { faces } = await execCommand<FaceListResult>(`person-faces ${shq(path)} --sort date --spread 10`);
  return faces.map((face) => ({ path: `${face.facePath}/image.avif`, label: face.date?.slice(0, 4) }));
};

/** Someone's card: their portrait, which the pointer flips through their life from, their name, and `facts` or `personFacts`. */
export function PersonCard({ person, facts }: { person: PersonListEntry; facts?: string }) {
  return (
    <EntityCard
      title={person.name}
      href={personRoute(person)}
      kind='person'
      cover={person.cover}
      flip={person.cover ? () => facesOf(person.path) : undefined}
      description={facts ?? personFacts(person)}
    />
  );
}
