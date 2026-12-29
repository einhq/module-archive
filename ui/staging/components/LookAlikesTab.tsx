import type { DuplicatePage, DuplicateSet } from '@archive/media/api';
import type { StagingCategoryStatus } from '@archive/staging/api';
import { EmptyState, PageLoader, TablerIcon } from '@ein/ui/components';
import { useLoadMoreSentinel, usePhone, useShortcutHelp } from '@ein/ui/hooks';
import { countOf, shq, thumbnailUrl } from '@ein/ui/lib';
import { execCommand } from '@ein/ui/signals';
import { Alert, Button, Stack, Text } from '@mantine/core';
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useDecisionList } from '../hooks/useDecisionList.ts';
import type { DuplicateDecisionsHandle } from '../hooks/useDuplicateDecisions.ts';
import { usePageKeys } from '../hooks/usePageKeys.ts';
import { matchKey, VERSION_HELP, VERSION_KEYS, type VersionAction } from '../lib/duplicate-keys.ts';
import { FILE_SETS_READ, mergeRead } from '../lib/duplicate-sets.ts';
import {
  answerPlan,
  answersOf,
  filesIn,
  goesIn,
  groupLine,
  groupPlan,
  groupTitle,
  groupVersions,
  lookedAt,
  type VersionAnswer,
  type VersionGroup,
  versionsLine,
  viewOf,
} from '../lib/versions.ts';
import { Decided, DecisionRow } from './DecisionRow.tsx';
import { DecisionSection } from './DecisionSection.tsx';
import './duplicates.css';
import { FlipSheet } from './FlipSheet.tsx';
import { FolderPath } from './FolderPath.tsx';
import { JudgeCard } from './JudgeCard.tsx';
import { LookThrough } from './LookThrough.tsx';

type Props = {
  /** The category whose look-alikes are listed and decided on. */
  category: StagingCategoryStatus;
  /** The page's decisions about them, which go on when the tab is left. */
  decisions: DuplicateDecisionsHandle;
};

/** Cards drawn at a time. */
const CARDS = 20;

/** Folders a group names; the others are counted. */
const FOLDERS_NAMED = 2;

const keyOf = (set: DuplicateSet) => set.key;

/** The photos looked through, and where from. */
type Through = { title: string; sets: DuplicateSet[]; start: number; judged: boolean };

/**
 * The Look-alikes tab: the category's photos that are another in other bytes (`staging duplicates
 * --near`), told apart by what there is to decide. Those that are plainly lesser versions of one
 * that is kept, smaller or compressed harder, stand together by what they are and where they lie:
 * a group opens to flip through its photos, and goes at once. Each of the others is a card for a person
 * to judge, with only what differs between its versions. Either can be looked through large, one photo
 * after another (`LookThrough`). What is decided goes through the page's `decisions` and stands in
 * its place as a line saying what it did, with Undo.
 */
export function LookAlikesTab({ category, decisions }: Props) {
  const scope = category.path;
  const phone = usePhone();
  useShortcutHelp(VERSION_HELP.group, VERSION_HELP.entries);
  const { open, reads, decisions: made } = decisions;
  useEffect(() => open('near'), [open]);

  const latest = useRef(made);
  latest.current = made;
  const [soFar, setSoFar] = useState(0);
  const { list, error } = useDecisionList<DuplicateSet[]>(
    useCallback(async (signal) => {
      const sets: DuplicateSet[] = [];
      let cursor: string | null = null;
      do {
        const page: DuplicatePage = await execCommand<DuplicatePage>(
          `staging duplicates ${shq(scope)} --near --limit ${FILE_SETS_READ}${cursor ? ` --cursor ${shq(cursor)}` : ''}`,
          { signal },
        );
        sets.push(...page.sets);
        cursor = page.cursor;
        setSoFar(sets.length);
      } while (cursor !== null);
      return sets;
    }, [scope]),
    (held, now) => {
      const groupOf = new Map(groupVersions(held).groups.flatMap((group) => group.sets.map((set) => [set.key, group.id])));
      const whole = (id: string | undefined) => id !== undefined && latest.current.get(id)?.partial === false;
      return mergeRead(held, now, keyOf, (set) => whole(set.key) || whole(groupOf.get(set.key)));
    },
    reads,
  );
  const { groups, judge } = useMemo(() => groupVersions(list ?? []), [list]);

  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set());
  const [chosen, setChosen] = useState<ReadonlyMap<string, string>>(() => new Map());
  const [current, setCurrent] = useState<string | null>(null);
  const [through, setThrough] = useState<Through | null>(null);
  const [drawn, setDrawn] = useState(CARDS);
  const sentinelRef = useLoadMoreSentinel(drawn < judge.length, false, useCallback(() => setDrawn((count) => count + CARDS), [drawn]));

  const undecided = (id: string) => made.get(id)?.partial ?? true;
  /** Those of a group's photos not decided one by one. */
  const leftOf = (group: VersionGroup) => group.sets.filter((set) => undecided(set.key));
  const seen = (set: DuplicateSet) => viewOf(set, chosen.get(set.key));
  const keep = (set: DuplicateSet, id: string) => setChosen((before) => new Map(before).set(set.key, id));
  const toggle = (id: string) =>
    setOpened((before) => {
      const next = new Set(before);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  /** What the keys move over, in order: the groups with something left to remove, then the photos to judge. */
  const stops = [...groups.filter((group) => undecided(group.id) && leftOf(group).length > 0), ...judge.filter((set) => undecided(set.key))].map((each) =>
    'id' in each ? each.id : each.key
  );
  /** Put the keys on what follows `id`, when they are on it and it is about to be decided. */
  const leave = (id: string) => {
    if (current !== id) return;
    const at = stops.indexOf(id);
    setCurrent(stops[at + 1] ?? stops[at - 1] ?? null);
  };

  const answer = (set: DuplicateSet, which: VersionAnswer) => {
    const plan = answerPlan(scope, set, seen(set), which);
    if (!plan) return;
    leave(set.key);
    decisions.decide(plan);
  };
  const removeGroup = (group: VersionGroup) => {
    leave(group.id);
    decisions.decide(groupPlan(category, group, leftOf(group)));
  };
  const lookAtGroup = (group: VersionGroup, set?: DuplicateSet) => {
    const sets = set ? group.sets : leftOf(group);
    setThrough({ title: groupTitle(group), sets, start: set ? sets.indexOf(set) : 0, judged: false });
  };
  const lookAtJudged = (set?: DuplicateSet) => {
    const sets = set ? judge : judge.filter((each) => undecided(each.key));
    setThrough({ title: 'For you to judge', sets, start: set ? sets.indexOf(set) : 0, judged: true });
  };

  const act = (action: VersionAction) => {
    if (action === 'undo') return decisions.undoLast();
    const at = current === null ? -1 : stops.indexOf(current);
    if (action === 'next' || action === 'previous') {
      const to = stops[action === 'next' ? at + 1 : Math.max(0, at - 1)];
      if (to === undefined) return;
      setDrawn((count) => Math.max(count, judge.findIndex((set) => set.key === to) + 1));
      setCurrent(to);
      return;
    }
    const group = groups.find((each) => each.id === stops[at]);
    const set = judge.find((each) => each.key === stops[at]);
    if (group) {
      if (action === 'apply') removeGroup(group);
      else if (action === 'open') toggle(group.id);
      else if (action === 'through') lookAtGroup(group);
    } else if (set) {
      if (action === 'apply') answer(set, answersOf(set, seen(set)).find((each) => each.main)?.answer ?? 'both');
      else if (action === 'both') answer(set, 'both');
      else lookAtJudged(set);
    }
  };
  const modalOpen = useRef(false);
  modalOpen.current = through !== null;
  usePageKeys(!phone, (event) => matchKey(event, VERSION_KEYS), act, modalOpen);
  useEffect(() => {
    if (current !== null) document.querySelector(`[data-decision="${CSS.escape(current)}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [current]);

  if (!list) {
    return error
      ? <Alert color='red' mx='md'>{error}</Alert>
      : <PageLoader label={soFar > 0 ? `Reading the look-alikes: ${soFar.toLocaleString()} so far…` : 'Reading the look-alikes…'} />;
  }

  const listed = new Set([...groups.map((group) => group.id), ...list.map(keyOf)]);
  /** Decisions about what is no longer listed: made before the tab was opened, or with nothing left of it. */
  const loose = [...made.values()].filter((decision) => decision.kind === 'near' && !listed.has(decision.id));
  if (list.length === 0 && loose.length === 0) {
    return <EmptyState title='No look-alikes'>A photo that is one in the library, or another in this import, in another size or compression is listed here.</EmptyState>;
  }

  const waiting = groups.filter((group) => undecided(group.id)).map((group) => ({ ...group, sets: leftOf(group) })).filter((group) => group.sets.length > 0);
  const judging = judge.filter((set) => undecided(set.key));
  const files = filesIn([...waiting.flatMap((group) => group.sets), ...judging]);

  const bySet = new Map(list.map((set) => [set.key, set]));
  return (
    <Stack gap='xl' px='md' className='mrx-decisions'>
      <Text size='sm'>
        {files > 0
          ? (
            <>
              <b>{countOf(files, 'file', 'files')}</b> {versionsLine(waiting, judging)}
            </>
          )
          : 'No look-alikes left.'}
      </Text>
      {loose.length > 0 && <Stack gap='xs'>{loose.map(({ id }) => <Decided key={id} id={id} decisions={decisions} />)}</Stack>}
      {groups.length > 0 && (
        <DecisionSection title='Lesser versions' about='Alike in every way but size or compression. Flip through them, then remove a group at once.'>
          {groups.map((group) => {
            const left = leftOf(group);
            const shown = left.length > 0 ? { ...group, sets: left } : group;
            const named = group.folders.slice(0, FOLDERS_NAMED);
            const more = group.folders.length - named.length;
            return (
              <Decided key={group.id} id={group.id} decisions={decisions}>
                <DecisionRow
                  id={group.id}
                  current={group.id === current}
                  pictures={shown.sets.slice(0, 3).map(keptPicture)}
                  opened={opened.has(group.id)}
                  onToggle={() => toggle(group.id)}
                  actions={left.length > 0 && (
                    <>
                      <Button size='xs' variant='subtle' color='gray' leftSection={<TablerIcon name='eye' size={14} />} onClick={() => lookAtGroup(group)}>
                        Look through
                      </Button>
                      <Button size='xs' variant='default' onClick={() => removeGroup(group)}>Remove {goesIn(left).toLocaleString()}</Button>
                    </>
                  )}
                  sheet={() => (
                    <FlipSheet
                      category={category}
                      sets={group.sets}
                      decisions={decisions}
                      onKeepAll={(set) => answer(set, 'both')}
                      onLook={(set) => lookAtGroup(group, set)}
                    />
                  )}
                >
                  <Text size='sm' fw={600} mb={4}>{groupTitle(shown)}</Text>
                  <Text size='sm'>
                    In {named.map((folder, at) => (
                      <Fragment key={folder}>
                        {at > 0 && (more === 0 && at === named.length - 1 ? ' and ' : ', ')}
                        <FolderPath category={category} path={folder} />
                      </Fragment>
                    ))}
                    {more > 0 && ` and ${countOf(more, 'more folder', 'more folders')}`}
                  </Text>
                  <Text size='sm' c='dimmed'>{left.length > 0 ? groupLine(shown) : lookedAt(group.sets.map((set) => made.get(set.key)?.keeps === true))}</Text>
                </DecisionRow>
              </Decided>
            );
          })}
        </DecisionSection>
      )}
      {judge.length > 0 && (
        <DecisionSection
          title='For you to judge'
          about='Each of these could be worth keeping.'
          action={judging.length > 1 && (
            <Button size='xs' variant='subtle' color='gray' leftSection={<TablerIcon name='eye' size={14} />} onClick={() => lookAtJudged()}>Look through</Button>
          )}
        >
          <div className='mrx-judge'>
            {judge.slice(0, drawn).map((set) => (
              <div key={set.key}>
                <Decided id={set.key} decisions={decisions}>
                  <JudgeCard
                    category={category}
                    set={set}
                    view={seen(set)}
                    current={set.key === current}
                    onAnswer={(which) => answer(set, which)}
                    onKeep={(id) => keep(set, id)}
                    onLook={() => lookAtJudged(set)}
                  />
                </Decided>
              </div>
            ))}
          </div>
          <div ref={sentinelRef} style={{ height: 1 }} />
        </DecisionSection>
      )}
      {error && <Alert color='red'>{error}</Alert>}
      {through && (
        <LookThrough
          category={category}
          title={through.title}
          sets={through.sets.map((set) => bySet.get(set.key) ?? set)}
          start={through.start}
          judged={through.judged}
          viewOf={seen}
          decisions={decisions}
          onAnswer={answer}
          onKeep={keep}
          onClose={() => setThrough(null)}
        />
      )}
    </Stack>
  );
}

/** The version of a photo that is kept, as a small picture. */
const keptPicture = (set: DuplicateSet): string => {
  const kept = [...set.existing, ...set.staged].find((member) => member.id === set.keep) ?? set.staged[0];
  return thumbnailUrl(kept.previewPath, kept.thumbnails);
};
