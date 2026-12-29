import type { DuplicateMember, DuplicateSet } from '@archive/media/api';
import { usePhone } from '@ein/ui/hooks';
import { countOf, gridUrl } from '@ein/ui/lib';
import { Badge, Box, Button, Group, Text, UnstyledButton } from '@mantine/core';
import type { CategoryPlace } from '../lib/folders.ts';
import { answersOf, gainsLine, judgeWords, shownOf, type VersionAnswer, type VersionView } from '../lib/versions.ts';
import { Picture } from './DecisionRow.tsx';
import { VersionFacts } from './VersionFacts.tsx';

/** Versions side by side at most, on a phone and wider; the others are seen looking through it. */
const ROOM = { phone: 3, desktop: 4 };

type Props = {
  category: CategoryPlace;
  set: DuplicateSet;
  view: VersionView;
  current: boolean;
  onAnswer: (answer: VersionAnswer) => void;
  /** Keep this one of its files instead. */
  onKeep: (id: string) => void;
  /** Look at it large. */
  onLook: () => void;
};

/**
 * A photo whose versions a person judges: why, its versions side by side with what differs between
 * them, and what can be answered, the one suggested first. Another of its staged files can be kept instead.
 */
export function JudgeCard({ category, set, view, current, onAnswer, onKeep, onLook }: Props) {
  const room = usePhone() ? ROOM.phone : ROOM.desktop;
  const { title, about } = judgeWords(set, view);
  const members = shownOf(view, room);
  const more = view.members.length - members.length;
  const gains = gainsLine(set, view);
  const tag = (member: DuplicateMember) => {
    if (view.goes.has(member.id)) return <Badge size='md' tt='none' color='dark'>Goes</Badge>;
    return <Badge size='md' tt='none' color='teal'>{view.better === member ? 'Better' : 'Stays'}</Badge>;
  };
  return (
    <Box className='mrx-decision mrx-judge-card' data-decision={set.key} aria-current={current || undefined}>
      <div>
        <Text size='sm' fw={600}>{title}</Text>
        {about && <Text size='xs' c='dimmed'>{about}</Text>}
      </div>
      <VersionFacts
        category={category}
        members={members}
        goes={view.goes}
        onKeep={set.where === 'inbox' && set.blocked !== 'keep-not-writable' ? onKeep : undefined}
        head={(member) => (
          <UnstyledButton className='mrx-facts-picture' data-fate={view.goes.has(member.id) ? 'goes' : 'stays'} aria-label={`Look at ${member.name}`} onClick={onLook}>
            <Picture src={gridUrl(member.previewPath, member.thumbnails)} />
            <span>{tag(member)}</span>
          </UnstyledButton>
        )}
      />
      {(gains || more > 0) && (
        <Text size='xs' c='dimmed'>{[gains, more > 0 ? `${countOf(more, 'more version is', 'more versions are')} not shown here.` : null].filter(Boolean).join(' ')}</Text>
      )}
      <Group gap='xs'>
        {answersOf(set, view).map(({ answer, label, main }) => (
          <Button
            key={answer}
            size='xs'
            variant={main ? 'filled' : answer === 'remove' ? 'subtle' : 'default'}
            color={!main && answer === 'remove' ? 'gray' : undefined}
            onClick={() => onAnswer(answer)}
          >
            {label}
          </Button>
        ))}
      </Group>
    </Box>
  );
}
