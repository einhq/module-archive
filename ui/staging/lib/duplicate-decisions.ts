/**
 * The decisions about a category's duplicate sets, one for its Duplicates and Look-alikes tabs:
 * sets removed or kept apart, off the list at once and run through a serial queue, a bulk run over
 * a whole class with its progress and Stop, and what Z undoes. It outlives the tabs, whose open one
 * says which sets it lists, and the category's page (`held-decisions.ts`). Pure.
 */
import type { DuplicateResolveResult, DuplicateSeparateResult, DuplicateSet } from '@archive/media/api';
import type { StagingUndoResult } from '@archive/staging/api';
import { bulkCommand, countWord, type DuplicateClass, resolveCommand, separateCommand, undoCommands } from './duplicate-sets.ts';

/** A bulk run: how many files it dropped, how many are left, its journal entries, and whether it was told to stop. */
export type DuplicateBulk = { tab: DuplicateClass; dropped: number; remaining: number | null; journal: string[]; stopping: boolean };

/** What the tabs draw: the run under way, and the keys of the sets decided on, which no list shows. */
export type DuplicateDecisionState = { bulk: DuplicateBulk | null; hidden: ReadonlySet<string> };

/** The list on screen: its class, whether it holds a set, hidden or not, and how to read it again. */
type OpenDuplicateList = Pick<DuplicateClass, 'kind' | 'where'> & { has: (key: string) => boolean; reload: () => void };

/** A command the decisions run in their turn, and what follows as it ends. */
export type DecisionTask<T> = {
  label: string;
  run: () => Promise<T>;
  onDone: (result: T) => void;
  onFail: (error: Error) => void;
  /** It was cancelled before it ran. */
  onCancel?: () => void;
};

/** What the decisions ask of what holds them. */
export type DuplicateDecisionHost = {
  /** The path of the category whose files are resolved. */
  scope: string;
  /** Their serial queue: `enqueue` answers the task's id, `cancel` whether the task had yet to start. */
  queue: { enqueue: <T>(task: DecisionTask<T>) => number; cancel: (id: number) => boolean };
  exec: <T>(command: string) => Promise<T>;
  /** Say how a decision ended, in place of what was said last, with Undo when it can be undone. */
  say: (message: string, undo?: () => void, color?: 'red' | 'yellow' | 'green') => void;
  /** Files were dropped or came back, so the category's numbers changed. */
  changed: () => void;
  /** The state is another. */
  update: (state: DuplicateDecisionState) => void;
};

export type DuplicateDecisions = {
  /** Drop a set's files but the one kept: the set's own, or the staged file `keep`. */
  remove: (set: DuplicateSet, keep?: string) => void;
  /** Record that a set's files are not the same picture. */
  keepApart: (set: DuplicateSet) => void;
  /** Resolve every set of a class of `count` files that resolves unasked, a bounded call at a time; nothing while a run is under way. */
  startBulk: (tab: DuplicateClass, count: number) => void;
  /** End the run: at once when its next call has not started, otherwise once that is done. */
  stopBulk: () => void;
  /** Undo the last removal of this visit not undone yet. */
  undoLast: () => void;
  /** A new visit to the category begins: what was removed before it is no longer `undoLast`'s, only its message's Undo. */
  newVisit: () => void;
  /** The journal entries `ids` were undone elsewhere, so no undo here is for them. */
  undone: (ids: readonly string[]) => void;
  /** Say which list is on screen; returns how to say it no longer is. */
  open: (list: OpenDuplicateList) => () => void;
  /**
   * A list is being read from its start. Call what it returns once the page is there: the sets
   * decided before the read are then hidden no longer, since the page has them only if they came back.
   */
  reading: () => () => void;
};

/** A removal: what it is called, its class, the queue's task (0 for a bulk run), and the journal entries its answer named. */
type Taken = { label: string; tab: Pick<DuplicateClass, 'kind' | 'where'>; queued: number; keys: string[]; journal: string[] };

export function createDuplicateDecisions({ scope, queue, exec, say, changed, update }: DuplicateDecisionHost): DuplicateDecisions {
  let bulk: DuplicateBulk | null = null;
  /** The queue's task of the run's next call. */
  let bulkTask = 0;
  /** The sets decided on, by key: whether the decision's command has succeeded. */
  const decided = new Map<string, boolean>();
  let taken: Taken[] = [];
  /** The removals of earlier visits. */
  let earlier = new Set<Taken>();
  let list: OpenDuplicateList | null = null;

  const publish = () => update({ bulk, hidden: new Set(decided.keys()) });
  const setBulk = (next: DuplicateBulk | null) => {
    bulk = next;
    publish();
  };
  const hide = (key: string) => {
    decided.set(key, false);
    publish();
  };
  const show = (keys: readonly string[]) => {
    for (const key of keys) decided.delete(key);
    publish();
  };
  const forget = (entry: Taken) => {
    taken = taken.filter((each) => each !== entry);
  };

  /** Cancelled when it has not run, otherwise its journal entries undone behind it in the queue; once only. */
  const undo = (entry: Taken) => {
    if (!taken.includes(entry)) return;
    forget(entry);
    if (queue.cancel(entry.queued)) return;
    queue.enqueue({
      label: `Undoing: ${entry.label}`,
      run: async () => {
        const answers: StagingUndoResult[] = [];
        for (const line of undoCommands(entry.journal)) answers.push(await exec<StagingUndoResult>(line));
        return answers;
      },
      onDone: (answers) => {
        const failed = answers.flatMap((answer) => answer.failed);
        show(entry.keys);
        const listed = list?.kind === entry.tab.kind && list.where === entry.tab.where;
        if (entry.keys.length === 0 || (listed && entry.keys.some((key) => !list?.has(key)))) list?.reload();
        say(failed.length > 0 ? `Undone in part: ${failed[0].reason}` : `Undone: ${entry.label}`, undefined, failed.length > 0 ? 'yellow' : undefined);
        changed();
      },
      onFail: (err) => say(`Couldn't undo: ${err.message}`, undefined, 'red'),
    });
  };

  const remove = (set: DuplicateSet, keep?: string) => {
    hide(set.key);
    const entry: Taken = {
      label: `Removing ${countWord(set.kind, set.discard.length)}`,
      tab: { kind: set.kind, where: set.where },
      queued: 0,
      keys: [set.key],
      journal: [],
    };
    entry.queued = queue.enqueue({
      label: entry.label,
      run: () => exec<DuplicateResolveResult>(resolveCommand(scope, [set.key], keep)),
      onDone: (answer) => {
        if (answer.resolved === 0) {
          forget(entry);
          show([set.key]);
          say(`Left as it is: ${answer.skipped[0]?.reason ?? 'it changed'}`, undefined, 'red');
          return;
        }
        decided.set(set.key, true);
        entry.journal = answer.journal ? [answer.journal] : [];
        say(`${answer.discarded.toLocaleString()} removed`, entry.journal.length > 0 ? () => undo(entry) : undefined, 'green');
        changed();
      },
      onFail: (err) => {
        forget(entry);
        show([set.key]);
        say(`Couldn't remove the ${set.kind === 'near' ? 'look-alikes' : 'copies'}: ${err.message}`, undefined, 'red');
      },
      onCancel: () => show([set.key]),
    });
    taken = [...taken, entry];
  };

  const keepApart = (set: DuplicateSet) => {
    const command = separateCommand(set);
    if (!command) return;
    hide(set.key);
    queue.enqueue({
      label: 'Keeping look-alikes apart',
      run: () => exec<DuplicateSeparateResult>(command),
      onDone: () => {
        decided.set(set.key, true);
        say('Kept apart: not the same picture', () => {
          queue.enqueue({
            label: 'Undoing: kept apart',
            run: () => exec<DuplicateSeparateResult>(`${command} --off`),
            onDone: () => {
              show([set.key]);
              if (list?.kind === set.kind) list.reload();
              changed();
            },
            onFail: (err) => say(`Couldn't undo: ${err.message}`, undefined, 'red'),
          });
        }, 'green');
        changed();
      },
      onFail: (err) => {
        show([set.key]);
        say(`Couldn't keep them apart: ${err.message}`, undefined, 'red');
      },
    });
  };

  /** The run is over: what it dropped is one decision, undone as one. */
  const endBulk = (run: DuplicateBulk, error?: Error) => {
    setBulk(null);
    const entry: Taken = { label: `Removing ${countWord(run.tab.kind, run.dropped)}`, tab: run.tab, queued: 0, keys: [], journal: run.journal };
    const undoable = run.journal.length > 0;
    if (undoable) taken = [...taken, entry];
    say(
      error ? `Stopped: ${error.message}` : `${countWord(run.tab.kind, run.dropped)} removed`,
      undoable ? () => undo(entry) : undefined,
      error ? 'red' : 'green',
    );
    list?.reload();
    changed();
  };

  /** The next call of the run, from `from`; the run ends when the class is done or it was told to stop. */
  const bulkStep = (run: DuplicateBulk, from: string | null) => {
    bulkTask = queue.enqueue({
      label: `Removing ${run.tab.bulk}: ${run.dropped.toLocaleString()} so far`,
      run: () => exec<DuplicateResolveResult>(bulkCommand(scope, run.tab, from)),
      onDone: (answer) => {
        const next: DuplicateBulk = {
          ...run,
          dropped: run.dropped + answer.discarded,
          remaining: answer.remaining,
          journal: answer.journal ? [...run.journal, answer.journal] : run.journal,
          stopping: bulk?.stopping ?? false,
        };
        if (!answer.more || next.stopping) {
          endBulk(next);
          return;
        }
        setBulk(next);
        bulkStep(next, answer.cursor);
      },
      onFail: (err) => endBulk(run, err),
    });
  };

  return {
    remove,
    keepApart,
    startBulk: (tab, count) => {
      if (bulk) return;
      const run: DuplicateBulk = { tab, dropped: 0, remaining: count, journal: [], stopping: false };
      setBulk(run);
      bulkStep(run, null);
    },
    stopBulk: () => {
      if (!bulk) return;
      if (queue.cancel(bulkTask)) endBulk(bulk);
      else setBulk({ ...bulk, stopping: true });
    },
    undoLast: () => {
      const last = taken.at(-1);
      if (last && !earlier.has(last)) undo(last);
    },
    newVisit: () => {
      earlier = new Set(taken);
    },
    undone: (ids) => {
      taken = taken.flatMap((entry) => {
        if (!entry.journal.some((id) => ids.includes(id))) return [entry];
        entry.journal = entry.journal.filter((id) => !ids.includes(id));
        return entry.journal.length > 0 ? [entry] : [];
      });
    },
    open: (opened) => {
      list = opened;
      return () => {
        if (list === opened) list = null;
      };
    },
    reading: () => {
      const before = [...decided].filter(([, done]) => done).map(([key]) => key);
      return () => {
        // One undone and decided on again since is a decision of its own.
        const gone = before.filter((key) => decided.get(key));
        if (gone.length > 0) show(gone);
      };
    },
  };
}
