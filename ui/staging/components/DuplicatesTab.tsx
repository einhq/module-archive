import type { DuplicateKind, DuplicatePage, DuplicateSet } from '@archive/media/api';
import type { StagingCategoryStatus } from '@archive/staging/api';
import { Dialog, DialogActions, EmptyState, PageLoader, TablerIcon } from '@ein/ui/components';
import { useLoadMoreSentinel } from '@ein/ui/hooks';
import { dialogPath, execCommand, isLightboxOpen } from '@ein/ui/signals';
import { Alert, Box, Button, Group, SegmentedControl, Stack, Text } from '@mantine/core';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { DuplicateDecisionsHandle } from '../hooks/useDuplicateDecisions.ts';
import { appendSets, countWord, DUPLICATE_CLASSES, type DuplicateClass, pageCommand, withoutSets } from '../lib/duplicate-sets.ts';
import { keysAllowed, type KeyTarget } from '../lib/triage-keys.ts';
import { CompareDialog } from './CompareDialog.tsx';
import { DuplicateSetView } from './DuplicateSetView.tsx';

type Props = {
  /** What the tab lists: exact copies (Duplicates), or the same picture in other bytes (Look-alikes). */
  kind: DuplicateKind;
  /** The category whose files are listed and resolved. */
  category: StagingCategoryStatus;
  /** The page's decisions about the category's sets, which go on when the tab is left. */
  decisions: DuplicateDecisionsHandle;
};

const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error);

/**
 * The Duplicates tab, the category's exact copies, or the Look-alikes tab, its pictures that are
 * another in other bytes, as `kind` says: read from the findings each staged photo carries
 * (`staging duplicates`), one class at a time — of library photos, or within this import — a page
 * of sets at a time as the list scrolls. Each set shows the file kept, why, what it would gain, and
 * the files it drops; **Remove** drops them (`staging dedupe`), at once off the list, through the
 * page's `decisions`, with Undo in the message, on Z and on the Done tab. **Compare** shows a
 * set's files side by side (`CompareDialog`), where another can be kept; **Not the same picture**
 * records that look-alikes are not (`staging separate`). **Remove all** resolves every set of the
 * class that resolves unasked — copies, and smaller versions of library photos — and undoes as
 * one; the page shows its progress, and no set is decided on meanwhile. J and K move between
 * sets, Enter removes what the one marked drops, C compares it.
 */
export function DuplicatesTab({ kind, category, decisions }: Props) {
  const classes = DUPLICATE_CLASSES[kind];
  const counts = (tab: DuplicateClass) => (kind === 'exact' ? category.counts.copies : category.counts.near)[tab.where];
  const { bulk, hidden, backlog } = decisions;
  // Opened during a run of its own kind, the tab is on the class the run is of.
  const [current, setCurrent] = useState<string>(() => (bulk?.tab.kind === kind ? bulk.tab : classes.find((tab) => counts(tab) > 0) ?? classes[0]).where);
  const tab = classes.find((each) => each.where === current) ?? classes[0];
  const [comparing, setComparing] = useState<DuplicateSet | null>(null);
  const scope = category.path;

  const [sets, setSets] = useState<DuplicateSet[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [focus, setFocus] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const latest = useRef<AbortController | null>(null);
  /** Whether the list is being read from its start. */
  const rereading = useRef(false);
  const { open, reading } = decisions;

  /** Read the first page of the class, or the page after `after`; only the latest read is kept. */
  const load = useCallback(async (after: string | null) => {
    latest.current?.abort();
    const run = new AbortController();
    latest.current = run;
    rereading.current = after === null;
    const landed = after === null ? reading() : undefined;
    setLoading(true);
    setError(null);
    try {
      const page = await execCommand<DuplicatePage>(pageCommand(scope, tab, after), { signal: run.signal });
      if (run !== latest.current) return;
      setSets((held) => after === null ? page.sets : appendSets(held, page.sets));
      setCursor(page.cursor);
      landed?.();
    } catch (err) {
      if (run === latest.current) setError(messageOf(err));
    } finally {
      if (run === latest.current) {
        rereading.current = false;
        setLoading(false);
      }
    }
  }, [scope, kind, current, reading]);

  useEffect(() => {
    setSets([]);
    setCursor(null);
    void load(null);
  }, [load]);
  useEffect(() => () => latest.current?.abort(), []);

  const loadMore = useCallback(() => {
    if (cursor !== null) void load(cursor);
  }, [cursor, load]);
  const sentinelRef = useLoadMoreSentinel(cursor !== null && error === null, loading, loadMore);

  const visible = withoutSets(sets, hidden);
  const setsRef = useRef(sets);
  setsRef.current = sets;
  // A list being read from its start may come without a set it holds now, so it holds none.
  useEffect(
    () => open({ kind, where: tab.where, has: (key) => !rereading.current && setsRef.current.some((set) => set.key === key), reload: () => void load(null) }),
    [open, kind, tab.where, load],
  );

  /** Remove what a set drops, and mark the set after it. */
  const resolve = (set: DuplicateSet, keep?: string) => {
    const index = visible.findIndex((each) => each.key === set.key);
    setFocus(visible[index + 1]?.key ?? visible[index - 1]?.key ?? null);
    decisions.remove(set, keep);
  };

  const startBulk = () => {
    setConfirming(false);
    decisions.startBulk(tab, counts(tab));
  };

  // J and K move between sets, Enter removes what the marked one drops, Z undoes this visit's last removal.
  const keyRef = useRef<(event: KeyboardEvent) => void>(() => {});
  keyRef.current = (event: KeyboardEvent) => {
    const context = { lightboxOpen: isLightboxOpen.peek(), dialogOpen: dialogPath.peek() !== null, modalOpen: confirming || comparing !== null };
    if (event.ctrlKey || event.metaKey || event.altKey || !keysAllowed(event.target as KeyTarget | null, context, event.key)) return;
    const key = event.key.toLowerCase();
    const at = visible.findIndex((set) => set.key === focus);
    if (key === 'j' || key === 'k') {
      const next = visible[key === 'j' ? at + 1 : Math.max(0, at - 1)];
      if (next) setFocus(next.key);
    } else if (event.key === 'Enter' && at >= 0 && bulk === null && (visible[at].bulk || visible[at].blocked === 'needs-review')) resolve(visible[at]);
    else if (key === 'c' && at >= 0 && bulk === null) setComparing(visible[at]);
    else if (key === 'z') decisions.undoLast();
    else return;
    event.preventDefault();
  };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => keyRef.current(event);
    globalThis.addEventListener('keydown', onKey);
    return () => globalThis.removeEventListener('keydown', onKey);
  }, []);
  useEffect(() => {
    if (focus === null) return;
    document.querySelector(`[data-duplicate-set="${CSS.escape(focus)}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [focus]);

  const all = counts(tab);

  return (
    <Stack gap='md' px='md'>
      <Group justify='space-between' gap='xs'>
        <SegmentedControl
          size='xs'
          value={current}
          onChange={setCurrent}
          disabled={bulk?.tab.kind === kind}
          data={classes.map((each) => ({ value: each.where, label: `${each.label} ${counts(each).toLocaleString()}` }))}
        />
        <Group gap='xs'>
          {backlog > 0 && bulk === null && <Text size='xs' c='dimmed'>◌ {backlog.toLocaleString()} applying</Text>}
          {all > 0 && bulk === null && tab.bulk && (
            <Button
              size='xs'
              variant='light'
              color='red'
              leftSection={<TablerIcon name='trash' size={14} />}
              onClick={() => setConfirming(true)}
            >
              Remove all {kind === 'exact' ? countWord(kind, all) : 'smaller versions'}…
            </Button>
          )}
        </Group>
      </Group>

      {error && visible.length === 0
        ? <Alert color='red'>{error}</Alert>
        : loading && sets.length === 0
        ? <PageLoader label={kind === 'exact' ? 'Reading the copies…' : 'Reading the look-alikes…'} />
        : visible.length === 0 && cursor === null
        ? <EmptyState title={kind === 'exact' ? 'No copies here' : 'No look-alikes here'}>{tab.empty}</EmptyState>
        : (
          <Stack gap='sm'>
            {visible.map((set) => (
              <Box key={set.key} data-duplicate-set={set.key}>
                <DuplicateSetView
                  set={set}
                  focused={set.key === focus}
                  disabled={bulk !== null}
                  onResolve={resolve}
                  onFocus={(each) => setFocus(each.key)}
                  onCompare={setComparing}
                  onSeparate={decisions.keepApart}
                />
              </Box>
            ))}
            {error && <Alert color='red'>{error}</Alert>}
            <Box ref={sentinelRef} h={1} />
            {loading && sets.length > 0 && <PageLoader label={kind === 'exact' ? 'Reading more copies…' : 'Reading more look-alikes…'} />}
          </Stack>
        )}

      <Dialog opened={confirming} onClose={() => setConfirming(false)} title={`Remove all ${tab.bulk}?`} icon='trash' pattern='staging' size='sm'>
        <Text size='sm'>
          {kind === 'exact' ? countWord(kind, all) : 'The staged photos that are smaller versions of library photos'}{' '}
          go to your trash, each once the file kept is filled in with what the dropped one has and it lacks. A set whose kept file is gone or that you cannot fill in is left
          as it is{kind === 'near' ? ', and so is any that may be two shots rather than one picture twice' : ''}. One message undoes it all, and so does the Done tab.
        </Text>
        <DialogActions>
          <Button variant='default' onClick={() => setConfirming(false)}>Cancel</Button>
          <Button color='red' onClick={startBulk}>Remove {kind === 'exact' ? countWord(kind, all) : 'them'}</Button>
        </DialogActions>
      </Dialog>

      <CompareDialog
        set={comparing}
        onClose={() => setComparing(null)}
        onResolve={(set, keep) => {
          setComparing(null);
          resolve(set, keep === set.keep ? undefined : keep);
        }}
        onSeparate={(set) => {
          setComparing(null);
          decisions.keepApart(set);
        }}
      />
    </Stack>
  );
}
