import type { DuplicateSet } from '@archive/media/api';
import { Dialog, TablerIcon } from '@ein/ui/components';
import { useShortcutHelp } from '@ein/ui/hooks';
import { ActionIcon, Button, Group, Progress, Text } from '@mantine/core';
import { useRef, useState } from 'react';
import type { DuplicateDecisionsHandle } from '../hooks/useDuplicateDecisions.ts';
import { usePageKeys } from '../hooks/usePageKeys.ts';
import { matchKey, THROUGH_HELP, THROUGH_KEYS, type ThroughAction } from '../lib/duplicate-keys.ts';
import type { CategoryPlace } from '../lib/folders.ts';
import { answersOf, gainsLine, judgeWords, type VersionAnswer, versionNames, type VersionView } from '../lib/versions.ts';
import { DecisionLine } from './DecisionRow.tsx';
import { VersionFacts } from './VersionFacts.tsx';
import { VersionsAhead, VersionStage } from './VersionStage.tsx';

/** Versions compared side by side at most; of more, the one shown beside the one kept. */
const COLUMNS = 3;

type Props = {
  category: CategoryPlace;
  /** What its photos have in common. */
  title: string;
  /** Those looked through, in order, and the one it opens on. */
  sets: readonly DuplicateSet[];
  start: number;
  /** A person judges them, so each says why, and another of its staged files can be kept. */
  judged: boolean;
  viewOf: (set: DuplicateSet) => VersionView;
  decisions: DuplicateDecisionsHandle;
  onAnswer: (set: DuplicateSet, answer: VersionAnswer) => void;
  /** Keep this one of its files instead. */
  onKeep: (set: DuplicateSet, id: string) => void;
  onClose: () => void;
};

/**
 * Look-alikes one photo at a time, large: its versions in the same place, what differs between them,
 * and what can be answered. An answer is acted on at once and the next photo not answered yet comes
 * by itself; after the last the dialog closes. One answered before says so, with Undo.
 */
export function LookThrough({ category, title, sets, start, judged, viewOf, decisions, onAnswer, onKeep, onClose }: Props) {
  const [at, setAt] = useState(start);
  const [shown, setShown] = useState(0);
  useShortcutHelp(THROUGH_HELP.group, THROUGH_HELP.entries);

  const set = sets[at];
  const view = viewOf(set);
  const { members } = view;
  const decision = decisions.decisions.get(set.key);
  const open = decision === undefined || decision.partial;
  const answers = open ? answersOf(set, view) : [];
  const onScreen = members[shown] ?? members[0];

  const go = (to: number) => {
    if (to >= sets.length) return onClose();
    if (to < 0) return;
    setAt(to);
    setShown(0);
  };
  const answer = (which: VersionAnswer) => {
    onAnswer(set, which);
    const next = sets.findIndex((each, index) => index > at && (decisions.decisions.get(each.key)?.partial ?? true));
    go(next < 0 ? sets.length : next);
  };
  const flip = (by: number) => setShown((shown + by + members.length) % members.length);

  const act = (action: ThroughAction) => {
    if (action === 'flip') flip(1);
    else if (action === 'flip-back') flip(-1);
    else if (action === 'next') go(at + 1);
    else if (action === 'previous') go(at - 1);
    else if (action === 'close') onClose();
    else if (action === 'undo') {
      const undone = decisions.undoLast();
      go(sets.findIndex((each) => each.key === undone));
    } else {
      const asked = action === 'main' ? answers.find((each) => each.main) : answers.find((each) => each.answer === action);
      if (asked) answer(asked.answer);
      else if (action === 'main' && !open) go(at + 1);
    }
  };
  const onTop = useRef(false);
  // A player keeps the keys it is played with.
  usePageKeys(true, (event) => (event.target as Element | null)?.closest?.('video, audio') ? undefined : matchKey(event, THROUGH_KEYS), act, onTop);

  const words = judged ? judgeWords(set, view) : null;
  const gains = gainsLine(set, view);
  const compared = members.length <= COLUMNS ? members : [members[0], onScreen === members[0] ? members.find((member) => view.goes.has(member.id)) ?? members[1] : onScreen];
  const main = answers.find((each) => each.main);
  const others = answers.filter((each) => each !== main);

  return (
    <Dialog
      opened
      onClose={onClose}
      size='screen'
      bleed
      ground='base'
      pattern='staging'
      title={title}
      subtitle={`${(at + 1).toLocaleString()} of ${sets.length.toLocaleString()}`}
      aside={sets.length > 1 && (
        <Group gap={2} wrap='nowrap'>
          <ActionIcon variant='subtle' color='gray' size='lg' aria-label='Previous photo' disabled={at === 0} onClick={() => go(at - 1)}>
            <TablerIcon name='chevron-left' size={20} />
          </ActionIcon>
          <ActionIcon variant='subtle' color='gray' size='lg' aria-label='Next photo' disabled={at === sets.length - 1} onClick={() => go(at + 1)}>
            <TablerIcon name='chevron-right' size={20} />
          </ActionIcon>
        </Group>
      )}
    >
      {sets.length > 1 && <Progress value={(100 * (at + 1)) / sets.length} size={3} radius={0} aria-hidden />}
      <div className='mrx-through' data-set={set.key}>
        <VersionStage key={set.key} members={members} names={versionNames(category, members)} shown={Math.min(shown, members.length - 1)} onShow={setShown} />
        <div className='mrx-through-panel'>
          <div className='mrx-through-facts'>
            {words && (
              <>
                <Text fw={600}>{words.title}</Text>
                <Text size='sm' c='dimmed' mb='sm'>{words.about}</Text>
              </>
            )}
            <VersionFacts
              category={category}
              members={compared}
              goes={view.goes}
              head={(member) => <span data-fate={view.goes.has(member.id) ? 'goes' : 'stays'}>{view.goes.has(member.id) ? 'Goes' : 'Stays'}</span>}
              onKeep={open && judged && set.where === 'inbox' && set.blocked !== 'keep-not-writable' ? (id) => onKeep(set, id) : undefined}
            />
            {gains && <Text size='xs' c='dimmed' mt={6}>{gains}</Text>}
          </div>
          <div className='mrx-through-actions'>
            {decision && (
              <Group gap='xs' wrap='nowrap' c='dimmed'>
                <DecisionLine decision={decision} decisions={decisions} />
              </Group>
            )}
            {main && <Button size='md' fz='sm' onClick={() => answer(main.answer)}>{main.label}</Button>}
            <div className='mrx-through-others'>
              {others.map(({ answer: which, label }) => <Button key={which} size='md' fz='sm' px='xs' variant='default' onClick={() => answer(which)}>{label}</Button>)}
              <Button size='md' fz='sm' variant='default' onClick={() => go(at + 1)}>{at === sets.length - 1 ? 'Close' : open ? 'Skip' : 'Next'}</Button>
            </div>
          </div>
        </div>
      </div>
      {sets[at + 1] && <VersionsAhead members={viewOf(sets[at + 1]).members} />}
    </Dialog>
  );
}
