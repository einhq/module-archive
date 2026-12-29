import { Radio } from '@mantine/core';
import type { ReactNode } from 'react';

/** Somewhere to keep a photo: where, what it is called there when that is worth saying, what becomes of what lies there, and whether it cannot be chosen. */
type Place = { id: string; where: ReactNode; named?: string; fate: string; blocked?: boolean };

/** What a place is and what becomes of what lies there, beside each other. */
export function PlaceText({ where, named, fate }: Pick<Place, 'where' | 'named' | 'fate'>) {
  return (
    <>
      <span>
        {where}
        {named && <span className='mrx-place-named'>{named}</span>}
      </span>
      <span className='mrx-place-fate'>{fate}</span>
    </>
  );
}

type Props = {
  /** What is chosen, for a screen reader. */
  label: string;
  places: readonly Place[];
  chosen: string;
  onChoose: (id: string) => void;
};

/** Where to keep photos that lie in several places, one of them chosen, and what each choice does there. */
export function Places({ label, places, chosen, onChoose }: Props) {
  return (
    <Radio.Group value={chosen} onChange={onChoose} aria-label={label}>
      <div className='mrx-places'>
        {places.map(({ id, blocked, ...place }) => (
          <Radio
            key={id}
            className='mrx-place'
            wrapperProps={{ 'data-chosen': id === chosen || undefined }}
            value={id}
            disabled={blocked}
            size='xs'
            color='teal'
            label={<PlaceText {...place} />}
            styles={{ label: { fontSize: 'var(--mantine-font-size-sm)' } }}
          />
        ))}
      </div>
    </Radio.Group>
  );
}
