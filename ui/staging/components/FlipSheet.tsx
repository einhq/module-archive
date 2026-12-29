import type { DuplicateMember, DuplicateSet } from '@archive/media/api';
import { TablerIcon } from '@ein/ui/components';
import { useLoadMoreSentinel } from '@ein/ui/hooks';
import { gridUrl, parentPath } from '@ein/ui/lib';
import { Box, Button, Group, Text, UnstyledButton } from '@mantine/core';
import { type KeyboardEvent, useCallback, useState } from 'react';
import type { DuplicateDecisionsHandle } from '../hooks/useDuplicateDecisions.ts';
import { type CategoryPlace, folderTrail } from '../lib/folders.ts';
import { goesOf, measures } from '../lib/versions.ts';
import { DecisionLine, Picture } from './DecisionRow.tsx';

/** Photos drawn at a time. */
const PAGE = 60;

type Props = {
  category: CategoryPlace;
  sets: readonly DuplicateSet[];
  decisions: DuplicateDecisionsHandle;
  /** Keep every version of a photo. */
  onKeepAll: (set: DuplicateSet) => void;
  /** Look at a photo large. */
  onLook: (set: DuplicateSet) => void;
};

/**
 * A group's photos, each with the version that goes in the same place as the one that stays: shown
 * while the pointer is over it, or for all of them while the button is held, so that one that is
 * another shot jumps out. Its versions can all be kept; a click looks at it large.
 */
export function FlipSheet({ category, sets, decisions, onKeepAll, onLook }: Props) {
  const [drawn, setDrawn] = useState(PAGE);
  const [flipped, setFlipped] = useState(false);
  const sentinelRef = useLoadMoreSentinel(drawn < sets.length, false, useCallback(() => setDrawn((count) => count + PAGE), [drawn]));
  const release = () => setFlipped(false);
  const held = (event: KeyboardEvent) => {
    if (event.key !== ' ') return;
    event.preventDefault();
    event.stopPropagation();
    setFlipped(event.type === 'keydown');
  };
  return (
    <>
      <Group gap='sm' mb='sm'>
        <Button
          size='xs'
          variant='default'
          leftSection={<TablerIcon name='arrows-exchange' size={14} />}
          onPointerDown={() => setFlipped(true)}
          onPointerUp={release}
          onPointerLeave={release}
          onPointerCancel={release}
          onKeyDown={held}
          onKeyUp={held}
          onBlur={release}
          onContextMenu={(event) => event.preventDefault()}
          style={{ touchAction: 'none', userSelect: 'none' }}
        >
          Hold to flip all
        </Button>
        <Text size='xs' c='dimmed' style={{ flex: '1 1 220px' }}>Every picture switches to its other version. The same picture stands still, another shot jumps.</Text>
      </Group>
      <div className='mrx-flips' data-flipped={flipped || undefined}>
        {sets.slice(0, drawn).map((set) => (
          <Flip
            key={set.key}
            category={category}
            set={set}
            decisions={decisions}
            onKeepAll={() => onKeepAll(set)}
            onLook={() => onLook(set)}
          />
        ))}
      </div>
      <div ref={sentinelRef} style={{ height: 1 }} />
    </>
  );
}

function Flip(
  { category, set, decisions, onKeepAll, onLook }: {
    category: CategoryPlace;
    set: DuplicateSet;
    decisions: DuplicateDecisionsHandle;
    onKeepAll: () => void;
    onLook: () => void;
  },
) {
  const decision = decisions.decisions.get(set.key);
  const kept = [...set.existing, ...set.staged].find((member) => member.id === set.keep) ?? set.staged[0];
  const goes = goesOf(set);
  const lesser = goes[0] ?? kept;
  const place = (member: DuplicateMember) => member.album?.name ?? (member.place === 'library' ? 'The library' : folderTrail(category, parentPath(member.path)).name);
  const caption = (member: DuplicateMember, side: 'keeps' | 'goes') => (
    <Text size='xs' c='dimmed' data-side={side} truncate>
      <Text span size='xs' c='bright'>{place(member)}{side === 'goes' && goes.length > 1 ? `, 1 of ${goes.length}` : ''}</Text>
      <br />
      {measures(member)}
    </Text>
  );
  return (
    <Box className='mrx-flip' data-set={set.key} data-decided={decision && !decision.partial ? true : undefined}>
      <UnstyledButton className='mrx-flip-pictures' aria-label={`Look at ${kept.name}`} onClick={onLook}>
        <Picture src={gridUrl(kept.previewPath, kept.thumbnails)} side='keeps' />
        <Picture src={gridUrl(lesser.previewPath, lesser.thumbnails)} side='goes' />
      </UnstyledButton>
      {decision
        ? (
          <Group gap={6} wrap='nowrap' mt={4} c='dimmed'>
            <DecisionLine decision={decision} decisions={decisions} />
          </Group>
        )
        : (
          <>
            <Box mt={4}>
              {caption(kept, 'keeps')}
              {caption(lesser, 'goes')}
            </Box>
            <Button className='mrx-flip-both' size='compact-xs' color='dark' onClick={onKeepAll}>
              {goes.length === 1 && set.existing.length + set.staged.length === 2 ? 'Keep both' : 'Keep all'}
            </Button>
          </>
        )}
    </Box>
  );
}
