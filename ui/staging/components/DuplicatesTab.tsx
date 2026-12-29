import type { DuplicateFolders, DuplicatePage, DuplicateSet } from '@archive/media/api';
import type { StagingCategoryStatus } from '@archive/staging/api';
import { EmptyState, PageLoader, TablerIcon } from '@ein/ui/components';
import { usePhone, useShortcutHelp } from '@ein/ui/hooks';
import { countOf, shq } from '@ein/ui/lib';
import { execCommand, notify } from '@ein/ui/signals';
import { Alert, Button, Stack, Text } from '@mantine/core';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useDecisionList } from '../hooks/useDecisionList.ts';
import type { DuplicateDecisionsHandle } from '../hooks/useDuplicateDecisions.ts';
import { usePageKeys } from '../hooks/usePageKeys.ts';
import {
  canKeepIn,
  copiesLeft,
  copiesLine,
  type CopyRow,
  copyRows,
  type InboxRow,
  type LibraryRow,
  NO_CHOICE,
  peekKeys,
  removePlan,
  removes,
  type RowChoice,
} from '../lib/copy-rows.ts';
import { COPY_HELP, COPY_KEYS, type CopyAction, matchKey, placeOf } from '../lib/duplicate-keys.ts';
import { countWord, FILE_SETS_READ, inRuns, mergeRead, namedSetsCommand } from '../lib/duplicate-sets.ts';
import { CopiesRow } from './CopiesRow.tsx';
import { Decided } from './DecisionRow.tsx';
import { DecisionSection } from './DecisionSection.tsx';
import './duplicates.css';

type Props = {
  /** The category whose copies are listed and removed. */
  category: StagingCategoryStatus;
  /** The page's decisions about them, which go on when the tab is left. */
  decisions: DuplicateDecisionsHandle;
};

type Rows = { library: LibraryRow[]; inbox: InboxRow[]; lost: number };

const idOf = (row: CopyRow) => row.id;

/**
 * The Duplicates tab: the category's files that are byte for byte another one, a row per folder
 * they lie in (`staging duplicates --by folder`), as which file of a photo is kept makes no
 * difference and only where it lies does. Those the library has are listed by staging folder, with
 * the albums they are in, and **Remove all** takes them all; those that lie more than once in the
 * import by the folders they lie in, one of them chosen to keep them. A row opens to show its photos,
 * each of which can be left out. What a row removes (`staging dedupe`) goes through the page's
 * `decisions`: the row becomes a line saying what it did, with Undo.
 */
export function DuplicatesTab({ category, decisions }: Props) {
  const scope = category.path;
  const phone = usePhone();
  useShortcutHelp(COPY_HELP.group, COPY_HELP.entries);
  const { open, reads, decisions: made } = decisions;
  useEffect(() => open('exact'), [open]);

  const latest = useRef(made);
  latest.current = made;
  const { list, error, again } = useDecisionList<Rows>(
    useCallback(async (signal) => {
      const read = await execCommand<DuplicateFolders>(`staging duplicates ${shq(scope)} --by folder`, { signal });
      return { ...copyRows(read), lost: read.lost };
    }, [scope]),
    (held, now) => {
      const stays = (row: CopyRow) => latest.current.get(row.id)?.partial === false;
      return { library: mergeRead(held.library, now.library, idOf, stays), inbox: mergeRead(held.inbox, now.inbox, idOf, stays), lost: now.lost };
    },
    reads,
  );
  const rows = useMemo<CopyRow[]>(() => list ? [...list.library, ...list.inbox] : [], [list]);

  const [choices, setChoices] = useState<ReadonlyMap<string, RowChoice>>(() => new Map());
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set());
  const [current, setCurrent] = useState<string | null>(null);
  const [repairing, setRepairing] = useState(false);
  const photos = usePeeks(scope, rows);

  const choiceOf = (row: CopyRow) => choices.get(row.id) ?? NO_CHOICE;
  const choose = (row: CopyRow, choice: RowChoice) => setChoices((before) => new Map(before).set(row.id, choice));
  const undecided = (row: CopyRow) => made.get(row.id)?.partial ?? true;
  const toggle = (row: CopyRow) =>
    setOpened((before) => {
      const next = new Set(before);
      if (!next.delete(row.id)) next.add(row.id);
      return next;
    });

  /** Remove what a row removes, and put the keys on the row after it. */
  const remove = (row: CopyRow) => {
    const waiting = rows.filter((each) => each === row || undecided(each));
    const at = waiting.indexOf(row);
    if (current === row.id) setCurrent((waiting[at + 1] ?? waiting[at - 1])?.id ?? null);
    decisions.decide(removePlan(category, row, choiceOf(row)));
  };

  const repair = async () => {
    setRepairing(true);
    try {
      await execCommand(`staging duplicates ${shq(scope)} --repair`);
      again();
    } catch (err) {
      notify({ message: `Couldn't look for them again: ${err instanceof Error ? err.message : String(err)}`, color: 'red' });
    } finally {
      setRepairing(false);
    }
  };

  const act = (action: CopyAction) => {
    if (action === 'undo') return decisions.undoLast();
    const waiting = rows.filter(undecided);
    const at = waiting.findIndex((row) => row.id === current);
    if (action === 'next' || action === 'previous') {
      const to = waiting[action === 'next' ? at + 1 : Math.max(0, at - 1)];
      if (to) setCurrent(to.id);
      return;
    }
    const row = waiting[at];
    if (!row) return;
    if (action === 'open') return toggle(row);
    if (action === 'apply') {
      if (removes(row, choiceOf(row)) > 0) remove(row);
      return;
    }
    const folder = row.place === 'inbox' ? row.set.folders[placeOf(action) ?? -1] : undefined;
    if (row.place === 'inbox' && folder && canKeepIn(row, folder)) choose(row, { ...choiceOf(row), keepIn: folder.path });
  };
  const noDialog = useRef(false);
  usePageKeys(!phone, (event) => matchKey(event, COPY_KEYS), act, noDialog);
  useEffect(() => {
    if (current !== null) document.querySelector(`[data-decision="${CSS.escape(current)}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [current]);

  if (!list) return error ? <Alert color='red' mx='md'>{error}</Alert> : <PageLoader label='Reading the copies…' />;

  const listed = new Set(rows.map(idOf));
  /** Decisions about rows that are no longer listed: made before the tab was opened, or with nothing left of the row. */
  const loose = [...made.values()].filter((decision) => decision.kind === 'exact' && !listed.has(decision.id));
  if (rows.length === 0 && loose.length === 0 && list.lost === 0) {
    return <EmptyState title='No duplicates'>A file that is byte for byte one in the library, or another in this import, is listed here.</EmptyState>;
  }
  const left = copiesLeft(rows.map((row) => ({ row, choice: choiceOf(row), decided: !undecided(row) })));

  const removeAll = (all: CopyRow[], done: (files: number) => string) => {
    const waiting = all.filter(undecided);
    const files = waiting.reduce((sum, row) => sum + removes(row, choiceOf(row)), 0);
    return { waiting, files, run: () => decisions.decideAll(waiting.map((row) => removePlan(category, row, choiceOf(row))), done) };
  };
  const inLibrary = removeAll(list.library, (files) => `${countWord('exact', files)} of library photos removed`);
  const inImport = removeAll(list.inbox, (files) => `${countWord('exact', files)} removed, each photo kept in the folder chosen for it`);
  const allButton = ({ waiting, files, run }: typeof inLibrary, primary: boolean) =>
    waiting.length > 1 && files > 0 && (
      <Button size='xs' w={{ base: '100%', xs: 'auto' }} variant={primary ? 'filled' : 'default'} leftSection={<TablerIcon name='trash' size={14} />} onClick={run}>
        Remove all {files.toLocaleString()}
      </Button>
    );

  const drawn = (row: CopyRow) => (
    <Decided key={row.id} id={row.id} decisions={decisions}>
      <CopiesRow
        category={category}
        row={row}
        choice={choiceOf(row)}
        onChoose={(choice) => choose(row, choice)}
        photos={photos}
        current={row.id === current}
        opened={opened.has(row.id)}
        onToggle={() => toggle(row)}
        onRemove={() => remove(row)}
      />
    </Decided>
  );

  return (
    <Stack gap='xl' px='md' className='mrx-decisions'>
      <Text size='sm'>
        {left.files > 0
          ? (
            <>
              <b>{countWord('exact', left.files)}</b> {copiesLine(left)}
            </>
          )
          : 'No copies left.'}
      </Text>
      {loose.length > 0 && <Stack gap='xs'>{loose.map(({ id }) => <Decided key={id} id={id} decisions={decisions} />)}</Stack>}
      {list.library.length > 0 && (
        <DecisionSection
          title='Already in the library'
          about='The library’s photo is always the one kept, so there is nothing to choose.'
          action={allButton(inLibrary, true)}
        >
          {list.library.map(drawn)}
        </DecisionSection>
      )}
      {list.inbox.length > 0 && (
        <DecisionSection title='Twice in this import' about='Choose the folder to keep each photo in.' action={allButton(inImport, false)}>
          {list.inbox.map(drawn)}
        </DecisionSection>
      )}
      {list.lost > 0 && (
        <Text size='sm' c='dimmed'>
          {countOf(list.lost, 'file was a copy of a photo that has moved or gone.', 'files were copies of photos that have moved or gone.')}
          <Button size='compact-sm' variant='subtle' ml={6} loading={repairing} onClick={() => void repair()}>
            Look for {list.lost === 1 ? 'its original' : 'their originals'} again
          </Button>
        </Text>
      )}
      {error && <Alert color='red'>{error}</Alert>}
    </Stack>
  );
}

/** The photos that stand for the rows while they are closed, by key, read once each. */
function usePeeks(scope: string, rows: readonly CopyRow[]): ReadonlyMap<string, DuplicateSet> {
  const [photos, setPhotos] = useState<ReadonlyMap<string, DuplicateSet>>(() => new Map());
  const asked = useRef(new Set<string>());
  useEffect(() => {
    const wanted = [...new Set(rows.flatMap(peekKeys))].filter((key) => !asked.current.has(key));
    for (const keys of inRuns(wanted, FILE_SETS_READ)) {
      for (const key of keys) asked.current.add(key);
      // Without them a row only lacks its pictures.
      execCommand<DuplicatePage>(namedSetsCommand(scope, keys)).then(
        (page) => setPhotos((held) => new Map([...held, ...page.sets.map((set) => [set.key, set] as const)])),
        () => {},
      );
    }
  }, [scope, rows]);
  return photos;
}
