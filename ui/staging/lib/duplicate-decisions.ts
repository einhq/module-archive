/**
 * The decisions about a category's copies and look-alikes, one list for its Duplicates and
 * Look-alikes tabs. A decision is drawn at once, in place of what it is about (a row, a group, a
 * set), and says there what it is doing and what it did. It runs through a serial queue, a bounded
 * call at a time, and is undone as one. It outlives the tabs, whose open one says which kind it
 * lists, and the category's page (`held-decisions.ts`). Pure.
 */
import type { DuplicateKind, DuplicateResolveResult } from '@archive/media/api';
import type { StagingReplaceResult, StagingUndoResult } from '@archive/staging/api';
import { skipWords, undoCommands } from './duplicate-sets.ts';

/** What a decision is about, does and says. */
export type DecisionPlan = {
  /** What it stands in place of: a row's, a group's or a set's id. */
  id: string;
  kind: DuplicateKind;
  /** While it waits and runs: "Removing 33 from Photos from 2019". */
  doing: string;
  /** Once done, with the files it dropped: "33 copies removed, kept in Harbour spring". */
  done: (files: number) => string;
  /** Its commands, in the order they run. */
  calls: string[];
  /** The files they drop in all; 0 when they keep everything. */
  files: number;
  /** The commands that undo it, for one that makes no journal entry. */
  undo?: string[];
  /** What it leaves may make a set of its own, so the lists are read again after it. */
  reread?: boolean;
};

/** `undoing` until the files are back; a decision undone is no longer one. */
type DecisionStage = 'waiting' | 'running' | 'done' | 'undoing';

/** A decision as its line shows it. */
export type Decision = {
  id: string;
  kind: DuplicateKind;
  stage: DecisionStage;
  text: string;
  /** More of its calls are to come, so it can be stopped between two. */
  stoppable: boolean;
  /** It ended before it was through or left some alone, so part of what it is about is still there. */
  partial: boolean;
  /** It keeps every file. */
  keeps: boolean;
};

/** How far what runs while its list is not on screen has come. */
type DecisionProgress = { what: string; dropped: number; files: number; stopping: boolean };

export type DuplicateDecisionState = {
  decisions: ReadonlyMap<string, Decision>;
  /** What is waiting or running of the kind that no open tab lists. */
  away: DecisionProgress | null;
  /** Counts the times the lists on screen no longer hold, so that they are read again. */
  reads: number;
};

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
  /** Do what `plan` says, unless its id has a decision that is not over. */
  decide: (plan: DecisionPlan) => void;
  /** Do all of `plans`, each a decision of its own; once they are over, `done` says so of all the files, with one Undo. */
  decideAll: (plans: DecisionPlan[], done: (files: number) => string) => void;
  /** Take back the decision about `id`: it is cancelled before its first call, and undone after. */
  undo: (id: string) => void;
  /** Take back the last decision about the kind on screen; answers what it was about. */
  undoLast: () => string | undefined;
  /** End the decision about `id` once the call in flight is done, keeping what it did. */
  stop: (id: string) => void;
  /** Cancel every decision that waits, and stop the one that runs. */
  stopAll: () => void;
  /** The journal entries `ids` were undone elsewhere, so no undo here is for them. */
  undone: (ids: readonly string[]) => void;
  /**
   * The list of `kind` is on screen, read from its start: the decisions about it that are over are
   * no longer shown. Returns how to say it was left.
   */
  open: (kind: DuplicateKind) => () => void;
};

/** What a call answers, of those a decision makes: `staging dedupe`, `staging separate` or `staging replace`. */
type Answer = Partial<Pick<DuplicateResolveResult, 'discarded' | 'journal' | 'skipped'> & Pick<StagingReplaceResult, 'replaced'>>;

type Entry = {
  plan: DecisionPlan;
  stage: DecisionStage;
  /** The queue's tasks of its calls. */
  tasks: number[];
  answered: number;
  dropped: number;
  journal: string[];
  skipped: DuplicateResolveResult['skipped'];
  /** What it was told while a call of its ran. */
  ending?: 'stop' | 'undo';
  /** What it says once it is over. */
  said: string;
  partial: boolean;
  /** It is over, or was called off: told to what made several at once, which says for all of them what they did. */
  settled?: (entry: Entry) => void;
};

const KIND_WORDS: Record<DuplicateKind, string> = { exact: 'copies', near: 'look-alikes' };

/** What a decision's line says: what it does and how far it has come, or what it did. */
const textOf = ({ plan, stage, dropped, ending, said }: Entry): string => {
  if (stage === 'done') return said;
  if (stage === 'undoing') return `Undoing: ${said}`;
  const so = stage === 'running' && dropped > 0 ? `: ${dropped.toLocaleString()} so far` : '';
  return `${plan.doing}${so}${ending === 'stop' ? ', stopping…' : ending === 'undo' ? ', then undoing it…' : ''}`;
};

export function createDuplicateDecisions({ queue, exec, say, changed, update }: DuplicateDecisionHost): DuplicateDecisions {
  /** The decisions shown, by what they are about. */
  const shown = new Map<string, Entry>();
  /** Those that can still be undone, the last made last: shown or only named by a message. */
  let made: Entry[] = [];
  /** Those made since the queue was last idle, whose files are what a run's progress is of. */
  let run: Entry[] = [];
  let listed: DuplicateKind | null = null;
  let reads = 0;

  const active = (entry: Entry) => entry.stage === 'waiting' || entry.stage === 'running';
  const left = (entry: Entry) => entry.plan.calls.length - entry.answered;

  const publish = () => {
    if (!run.some(active)) run = [];
    const away = run.filter((entry) => entry.plan.kind !== listed && entry.plan.files > 0);
    const kinds = [...new Set(away.map((entry) => KIND_WORDS[entry.plan.kind]))];
    update({
      decisions: new Map([...shown].map(([id, entry]) => [id, {
        id,
        kind: entry.plan.kind,
        stage: entry.stage,
        text: textOf(entry),
        stoppable: entry.stage === 'running' && left(entry) > 1 && entry.ending === undefined,
        partial: entry.partial,
        keeps: entry.plan.files === 0,
      }])),
      away: away.some(active)
        ? {
          what: kinds.join(' and '),
          dropped: away.reduce((sum, entry) => sum + entry.dropped, 0),
          files: away.reduce((sum, entry) => sum + entry.plan.files, 0),
          stopping: away.every((entry) => !active(entry) || entry.ending !== undefined),
        }
        : null,
      reads,
    });
  };

  /** Show it no longer; `stale` when the lists on screen no longer hold. */
  const hide = (entry: Entry, stale = false) => {
    if (shown.get(entry.plan.id) === entry) shown.delete(entry.plan.id);
    if (stale) reads++;
    publish();
  };
  const forget = (entry: Entry) => {
    made = made.filter((each) => each !== entry);
    run = run.filter((each) => each !== entry);
  };
  /** Cancel those of its calls that have not started. */
  const cancelRest = (entry: Entry) => {
    for (const task of entry.tasks) queue.cancel(task);
  };

  const enqueueUndo = (entry: Entry) => {
    made = made.filter((each) => each !== entry);
    entry.stage = 'undoing';
    publish();
    queue.enqueue({
      label: `Undoing: ${entry.plan.doing}`,
      run: async () => {
        const answers: Partial<StagingUndoResult>[] = [];
        for (const line of entry.plan.undo ?? undoCommands(entry.journal)) answers.push(await exec<Partial<StagingUndoResult>>(line));
        return answers;
      },
      onDone: (answers) => {
        const failed = answers.flatMap((answer) => answer.failed ?? []);
        hide(entry, true);
        if (failed.length > 0) say(`Undone in part: ${failed[0].reason}`, undefined, 'yellow');
        else if (entry.plan.kind !== listed) say(`Undone: ${entry.said}`);
        changed();
      },
      onFail: (error) => {
        entry.stage = 'done';
        made = [...made, entry];
        publish();
        say(`Couldn’t undo: ${error.message}`, undefined, 'red');
      },
    });
  };

  const undo = (entry: Entry) => {
    if (!made.includes(entry)) return;
    if (entry.stage === 'done') enqueueUndo(entry);
    else if (entry.stage === 'waiting') {
      cancelRest(entry);
      forget(entry);
      hide(entry);
      entry.settled?.(entry);
    } else if (entry.stage === 'running') {
      entry.ending = 'undo';
      cancelRest(entry);
      publish();
    }
  };

  const stop = (entry: Entry) => {
    if (entry.stage !== 'running' || entry.ending) return;
    entry.ending = 'stop';
    cancelRest(entry);
    publish();
  };

  /** Its last call is done, or failed with `error`: say what it did, and what it left. */
  const finish = (entry: Entry, error?: Error) => {
    const { plan, dropped, skipped } = entry;
    const did = plan.files > 0 ? dropped > 0 : error === undefined;
    const why = skipped.length > 0 ? skipWords(skipped[0].reason) : undefined;
    if (!did) {
      forget(entry);
      hide(entry, why !== undefined);
      if (error) say(`${plan.doing} failed: ${error.message}`, undefined, 'red');
      else if (entry.ending !== 'undo') say(`Nothing removed: ${why ?? skipWords('changed')}`, undefined, 'red');
      entry.settled?.(entry);
      return;
    }
    const alone = why === undefined
      ? ''
      : `. ${skipped.length === 1 ? '1 photo was left as it is' : `${skipped.length.toLocaleString()} photos were left as they are`}: ${why}`;
    entry.said = `${plan.done(dropped)}${error ? `, then it failed: ${error.message}` : entry.ending === 'stop' ? ', then stopped' : ''}${alone}`;
    entry.partial = error !== undefined || entry.ending === 'stop' || why !== undefined;
    entry.stage = 'done';
    changed();
    if (entry.ending === 'undo') {
      enqueueUndo(entry);
      entry.settled?.(entry);
      return;
    }
    if (entry.partial || plan.reread) reads++;
    publish();
    if (error) say(entry.said, () => undo(entry), 'red');
    else if (plan.kind !== listed && !entry.settled) say(entry.said, () => undo(entry), 'green');
    entry.settled?.(entry);
  };

  const start = (plan: DecisionPlan, settled?: Entry['settled']): Entry | undefined => {
    const before = shown.get(plan.id);
    if (plan.calls.length === 0 || (before && before.stage !== 'done')) return undefined;
    const entry: Entry = { plan, stage: 'waiting', tasks: [], answered: 0, dropped: 0, journal: [], skipped: [], said: '', partial: false, settled };
    shown.set(plan.id, entry);
    made = [...made, entry];
    run = [...run, entry];
    for (const command of plan.calls) {
      entry.tasks.push(queue.enqueue({
        label: plan.doing,
        run: () => {
          entry.stage = 'running';
          publish();
          return exec<Answer>(command);
        },
        onDone: (answer) => {
          entry.answered++;
          entry.dropped += answer.discarded ?? (answer.replaced === undefined ? 0 : 1);
          entry.skipped.push(...answer.skipped ?? []);
          if (answer.journal) entry.journal.push(answer.journal);
          if (left(entry) === 0 || entry.ending) finish(entry);
          else {
            publish();
            changed();
          }
        },
        onFail: (error) => {
          cancelRest(entry);
          finish(entry, error);
        },
      }));
    }
    publish();
    return entry;
  };

  return {
    decide: (plan) => {
      start(plan);
    },
    decideAll: (plans, done) => {
      const entries: Entry[] = [];
      let open = plans.length;
      const settled = () => {
        if (--open > 0) return;
        const over = entries.filter((entry) => entry.stage === 'done');
        const files = over.reduce((sum, entry) => sum + entry.dropped, 0);
        if (files > 0) say(done(files), () => over.forEach(undo), 'green');
      };
      for (const plan of plans) {
        const entry = start(plan, settled);
        if (entry) entries.push(entry);
        else open--;
      }
    },
    undo: (id) => {
      const entry = shown.get(id);
      if (entry) undo(entry);
    },
    undoLast: () => {
      const last = made.findLast((entry) => entry.plan.kind === listed && shown.get(entry.plan.id) === entry && entry.ending !== 'undo');
      if (last) undo(last);
      return last?.plan.id;
    },
    stop: (id) => {
      const entry = shown.get(id);
      if (entry) stop(entry);
    },
    stopAll: () => {
      for (const entry of [...run].reverse()) entry.stage === 'waiting' ? undo(entry) : stop(entry);
    },
    undone: (ids) => {
      for (const entry of made) {
        if (entry.stage !== 'done' || !entry.journal.some((id) => ids.includes(id))) continue;
        entry.journal = entry.journal.filter((id) => !ids.includes(id));
        if (entry.journal.length > 0) continue;
        forget(entry);
        hide(entry);
      }
    },
    open: (kind) => {
      listed = kind;
      for (const [id, entry] of shown) if (entry.plan.kind === kind && entry.stage === 'done') shown.delete(id);
      publish();
      return () => {
        if (listed !== kind) return;
        listed = null;
        publish();
      };
    },
  };
}
