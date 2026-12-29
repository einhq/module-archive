/**
 * The decisions about one category's suggested groups, held apart from its Sort tab: the groups
 * taken out of the stream while their command waits, the runs over many of them, what failed, and
 * what Z undoes. Leaving the tab, or the category's page, leaves them as they are, and the tab
 * shows the same on return. Pure: the hook `useGroupDecisions` keeps one per category, and
 * `useTakeoutDecisions` one about its Google Photos albums, for which a group here is an album.
 */
import type { StagingEditResult, StagingUndoResult } from '@archive/staging/api';
import { type BulkHandle, type BulkHost, type BulkSpec, createBulkRuns } from './bulk-run.ts';
import { partialAnswer } from './bulk.ts';
import { undoEntries } from './decision-commands.ts';
import type { DecisionRow, GroupRef } from './selection-command.ts';

/**
 * A decision on a group, as the queue carries it out: the one command, what it is called while it
 * waits, what a failure and a success say, the journal entries its answer names, and whether the
 * whole group leaves the stream (rather than some of its pictures).
 */
export type Decision<T, G extends DecisionRow = GroupRef> = {
  row: G;
  whole: boolean;
  command: string;
  label: string;
  failed: string;
  done: (answer: T) => string;
  journal: (answer: T) => string[];
  /** Refuse an answer that says the group changed under the reader, rather than file it. */
  check?: (answer: T) => void;
  /**
   * What is left to do once the command is through, in its turn of the queue: the rest of an album
   * just made, also when some of its pictures failed to move. Answers whether the decision can still
   * be undone. Never throws.
   */
  after?: (answer: T) => Promise<boolean>;
  /** An edit of the groups: those it made or changed are read again, and those it removed leave. */
  regrouped?: (answer: T) => StagingEditResult;
};

/** Why a decision on a group did not go through, and how to carry it out again through `decide`. */
type FailedDecision<G extends DecisionRow = GroupRef> = { message: string; again: (decide: <T>(decision: Decision<T, G>) => void) => void };

/** What the stream draws: the groups whose decision waits or runs, which it leaves out, and those whose decision failed, by name. */
type GroupDecisionState<G extends DecisionRow = GroupRef> = { pending: ReadonlySet<string>; failures: ReadonlyMap<string, FailedDecision<G>> };

/** The stream on screen, as the decisions act on it. */
export type OpenStream = {
  /** Groups decided: gone from the index. */
  remove: (names: string[]) => void;
  /** Groups changed, or given back: read them again. */
  reread: (paths: string[]) => void;
  /** Put the cursor on a group. */
  moveTo: (name: string) => void;
  /** Say it to a screen reader. */
  announce: (message: string) => void;
};

type GroupDecisionHost = {
  /** The directory of the category's groups. */
  albumsPath: string;
  /** Their serial queue; `backlog` is how many wait or run. */
  queue: BulkHost['queue'] & { backlog: () => number };
  exec: BulkHost['exec'];
  progress: BulkHost['progress'];
  /** Say what was done, with Undo, in place of the message before it. */
  say: (message: string, undo?: () => void, color?: 'red' | 'yellow' | 'green') => void;
  /** Forget the pictures kept of the album at `path`, which changed. */
  forget: (path: string) => void;
  /** The category's numbers changed. */
  changed: () => void;
};

export type GroupDecisions<G extends DecisionRow = GroupRef> = {
  state: () => GroupDecisionState<G>;
  /** Be told whenever the state is another; returns the unsubscribe. */
  subscribe: (listener: () => void) => () => void;
  /**
   * Carry out a decision: a whole group is pending at once, and the command waits its turn in the
   * queue. On success the group is gone from the index (or, for some of its pictures, read again)
   * and a message offers Undo; on failure it comes back with why.
   */
  decide: <T>(decision: Decision<T, G>) => void;
  /** Start a decision over many groups, which Z holds whole. */
  run: (spec: BulkSpec) => void;
  /** Undo the last decision of this visit not undone yet; one that has not run is cancelled. */
  undoLast: () => void;
  /** The journal entries `ids` were undone elsewhere, so no undo here is for them. */
  undone: (ids: readonly string[]) => void;
  /** Let go of why the decision on a group failed. */
  dismissFailure: (name: string) => void;
  /** Say which stream is on screen; returns how to say it no longer is. */
  open: (stream: OpenStream) => () => void;
  /** The category's page is on screen. It is the same visit as the last when something still waits or runs; what an earlier one decided is not `undoLast`'s. */
  visit: () => void;
};

/** A decision taken, and how to undo it. `spent` says that nothing is left to undo. */
type Taken = { undo: () => void; undone: (ids: readonly string[]) => void; spent: () => boolean };

export function createGroupDecisions<G extends DecisionRow = GroupRef>(
  { albumsPath, queue, exec, progress, say, forget, changed }: GroupDecisionHost,
): GroupDecisions<G> {
  let state: GroupDecisionState<G> = { pending: new Set(), failures: new Map() };
  const listeners = new Set<() => void>();
  let stream: OpenStream | null = null;
  /** The decisions of this visit, newest last; the spent ones go as the next is taken or undone. */
  let taken: Taken[] = [];
  const take = (entry: Taken) => {
    taken = [...taken.filter((each) => !each.spent()), entry];
  };

  const publish = (next: Partial<GroupDecisionState<G>>) => {
    state = { ...state, ...next };
    for (const listener of listeners) listener();
  };
  const hide = (names: readonly string[]) => publish({ pending: new Set([...state.pending, ...names]) });
  const show = (names: readonly string[]) => publish({ pending: new Set([...state.pending].filter((name) => !names.includes(name))) });
  const setFailure = (name: string, failure?: FailedDecision<G>) => {
    const failures = new Map(state.failures);
    if (failure) failures.set(name, failure);
    else failures.delete(name);
    publish({ failures });
  };
  const reread = (paths: readonly string[]) => {
    for (const path of paths) forget(path);
    if (paths.length > 0) stream?.reread([...paths]);
  };
  const remove = (names: string[]) => stream?.remove(names);

  const startRun = createBulkRuns({ queue, exec, progress, hide, show, remove, reread, changed });

  /**
   * What undoes a decision on `row`, apart from the decision itself, whose functions may hold all
   * that the stream drew: this is kept as long as the decision can be undone.
   */
  const track = (row: G, label: string) => {
    /** The queue's task of the decision. */
    let queued = 0;
    /** The entries its answer named and nobody undid yet; null until it has answered. */
    let journal: string[] | null = null;
    let over = false;
    const spent = () => over || journal?.length === 0;

    const undo = () => {
      if (spent()) return;
      over = true;
      // One that has not run is not undone: it never runs.
      if (queue.cancel(queued)) {
        stream?.announce(`${label}: cancelled.`);
        return;
      }
      // Queued behind the decision when it is still running, so what it answers is known by then.
      queue.enqueue<StagingUndoResult>({
        label: `Undoing: ${label}`,
        run: () => {
          if (journal && journal.length > 0) return exec<StagingUndoResult>(undoEntries(journal));
          return Promise.reject(new Error('it changed nothing that can be put back'));
        },
        onDone: ({ failed }) => {
          reread([row.path]);
          stream?.moveTo(row.name);
          say(failed.length > 0 ? `Undone in part: ${failed[0].reason}` : `Undone: ${label}`, undefined, failed.length > 0 ? 'yellow' : undefined);
          changed();
        },
        onFail: (error) => say(`Couldn't undo: ${error.message}`, undefined, 'red'),
      });
    };

    take({
      undo,
      undone: (ids) => {
        journal = journal && journal.filter((id) => !ids.includes(id));
      },
      spent,
    });
    return {
      undo,
      queuedAs: (id: number) => {
        queued = id;
      },
      answered: (entries: string[]) => {
        journal = entries;
      },
      failed: () => {
        over = true;
      },
    };
  };

  const decide = <T>(decision: Decision<T, G>) => {
    const { row, whole } = decision;
    if (whole) hide([row.name]);
    setFailure(row.name);
    const tracked = track(row, decision.label);
    let undoAllowed = true;
    const queued: number = queue.enqueue<T>({
      label: decision.label,
      run: async () => {
        const answer = await exec<T>(decision.command).catch(async (error) => {
          // An album made before some of its pictures failed to move is there: it gets its access and the rest all the same.
          const partial = decision.after && partialAnswer(error);
          if (partial) await decision.after!(partial as T);
          throw error;
        });
        decision.check?.(answer);
        if (decision.after) undoAllowed = await decision.after(answer);
        return answer;
      },
      onDone: (answer) => {
        if (whole) {
          remove([row.name]);
          show([row.name]);
        } else reread([row.path]);
        const edit = decision.regrouped?.(answer);
        if (edit) {
          remove(edit.groupsRemoved.map((path) => path.slice(albumsPath.length + 1)));
          reread([...edit.groupsCreated, ...edit.groupsChanged].filter((path) => !edit.groupsRemoved.includes(path)));
        }
        const journal = undoAllowed ? decision.journal(answer) : [];
        tracked.answered(journal);
        say(decision.done(answer), journal.length > 0 ? tracked.undo : undefined, 'green');
        changed();
      },
      onFail: (error) => {
        tracked.failed();
        queue.dismiss(queued);
        if (whole) show([row.name]);
        reread([row.path]);
        const message = `${decision.failed}: ${error.message}`;
        setFailure(row.name, { message, again: (through) => through(decision) });
        // The group says why itself, where it is on screen.
        if (!stream) say(message, undefined, 'red');
        changed();
      },
      onCancel: () => {
        if (!whole) return;
        show([row.name]);
        stream?.moveTo(row.name);
      },
    });
    tracked.queuedAs(queued);
  };

  return {
    state: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    decide,
    run: (spec) => {
      const handle: BulkHandle = startRun(spec);
      take({ undo: handle.undoAll, undone: handle.undone, spent: handle.spent });
    },
    undoLast: () => {
      taken = taken.filter((entry) => !entry.spent());
      const last = taken.at(-1);
      if (last) last.undo();
      else say('Nothing to undo from this visit; the Done tab lists every decision.');
    },
    undone: (ids) => {
      for (const entry of taken) entry.undone(ids);
    },
    dismissFailure: (name) => setFailure(name),
    open: (opened) => {
      stream = opened;
      return () => {
        // The next stream may be there already.
        if (stream === opened) stream = null;
      };
    },
    visit: () => {
      if (queue.backlog() === 0) taken = [];
    },
  };
}
