import { GROUPS, journalOf, leftOf, type Noun, partialAnswer, progressLine } from './bulk.ts';
import type { DecisionTask } from './duplicate-decisions.ts';
import { type Chunk, type DecisionRow, undoCommands } from './selection-command.ts';

/** A decision over many groups, as a run of calls through its category's queue. */
export type BulkSpec = {
  /** What the progress line calls the work: "Filing", "Discarding". */
  verb: string;
  /** What it decides on, when that is not groups. */
  noun?: Noun;
  /** What Z and the Done tab would call it: "Filing 214 groups in “Lake trip 2019”". */
  label: string;
  /** The calls, in order. */
  chunks: Chunk[];
  /** The calls that follow from the first one's answer (the album a new-album run made), counted in `total` already. */
  then?: (answer: unknown) => Chunk[];
  /** Told what each call answered, one that failed part-way too: an album it made is there for `last`. */
  answered?: (answer: unknown) => void;
  /**
   * Done once every other call is over, the run stopped or not, unless it was undone: what is left
   * to set on the album it made. Answers whether the run can still be undone. Never throws.
   */
  last?: () => Promise<boolean>;
  /** What the run decides in all, for the progress line. */
  total: { groups: number; files: number };
  /** What it says once done, from how many groups and pictures it decided. */
  done: (tally: { groups: number; files: number }) => string;
};

/** A run under way or done: what Z holds of it. */
export type BulkHandle = {
  label: string;
  /** Cancel the calls that have not run; false when none was left. */
  cancel: () => boolean;
  /** Undo what it did: cancel what has not run, then undo every journal entry it made, newest first. */
  undoAll: () => void;
  /** The journal entries `ids` were undone elsewhere, so Undo all is not for them. */
  undone: (ids: readonly string[]) => void;
  /** It is over with nothing left to undo. */
  spent: () => boolean;
};

type Action = { label: string; onClick: () => void };

/** The message that follows a run: changed as it goes, and at its end what it did. */
export type RunMessage = {
  update: (change: { message?: string; progress?: number; action?: Action | null }) => void;
  finish: (last: { message: string; color?: 'red' | 'green' | 'yellow'; action?: Action }) => void;
};

/** What the runs ask of what holds them. */
export type BulkHost = {
  /** The serial queue: `enqueue` answers the task's id, `cancel` whether the task had yet to start, `dismiss` forgets a failed one. */
  queue: {
    enqueue: <T>(task: Pick<DecisionTask<T>, 'label' | 'run'> & Partial<DecisionTask<T>>) => number;
    cancel: (id: number) => boolean;
    dismiss: (id: number) => void;
  };
  exec: <T>(command: string) => Promise<T>;
  /** Raise the message of a run. */
  progress: (first: { message: string; progress: number; action?: Action }) => RunMessage;
  /** Take groups out of the stream while their call waits, or bring them back. */
  hide: (names: string[]) => void;
  show: (names: string[]) => void;
  /** Groups decided whole: gone from the index. */
  remove: (names: string[]) => void;
  /** Groups changed, or given back: read again, their pictures forgotten. */
  reread: (paths: string[]) => void;
  /** The category's numbers changed. */
  changed: () => void;
};

/**
 * Decisions over many groups at once (`lib/selection-command.ts`): each call of a run waits its
 * turn in the category's serial queue, the groups it decides leave the view as soon as the run starts
 * and come back if their call fails or is cancelled, or if its answer leaves them as they were
 * (they changed meanwhile, or `staging accept` skipped them). A progress toast follows it ("Filing
 * 1,840 of 9,830 photos · 37 of 214 groups") with Cancel, which stops it after the call in flight;
 * once over it says what it did, with Undo all, which undoes every journal entry the run made,
 * newest first, at most 20 a call. Pure: what holds them (`group-decisions.ts`) gives the queue.
 */
export function createBulkRuns(host: BulkHost): (spec: BulkSpec) => BulkHandle {
  const { queue } = host;

  return (spec) => {
    const journal: string[] = [];
    /** Groups the run decided whole, in the order their calls answered. */
    const decided: DecisionRow[] = [];
    const touched = new Map<string, DecisionRow>();
    const queued = new Set<number>();
    const tally = { groups: 0, files: 0 };
    let failures = 0;
    let firstError = '';
    let open = 0;
    let stopping = false;
    let undone = false;
    let concluded = false;
    let followed = false;
    const noun = spec.noun ?? GROUPS;
    const progressed = () => progressLine(spec.verb, tally, spec.total, noun);

    const toast = host.progress({
      message: progressed(),
      progress: 0,
      action: { label: 'Cancel', onClick: () => cancel() },
    });

    const finish = () => {
      const did = spec.done(tally);
      const failed = failures > 0 ? ` ${failures} ${failures === 1 ? 'call' : 'calls'} failed: ${firstError}` : '';
      const undoable = !undone && journal.length > 0;
      toast.finish({
        message: `${did}${stopping ? ' (stopped)' : ''}.${failed}`,
        color: failures > 0 ? (tally.groups + tally.files > 0 ? 'yellow' : 'red') : 'green',
        // A run of one decision is undone as one decision is.
        ...(undoable ? { action: { label: journal.length > 1 || decided.length > 1 ? 'Undo all' : 'Undo', onClick: () => undoAll() } } : {}),
      });
      host.changed();
    };

    const settle = () => {
      open--;
      const share = spec.total.groups > 0 ? tally.groups / spec.total.groups : spec.total.files > 0 ? tally.files / spec.total.files : 1;
      toast.update({ message: progressed(), progress: Math.min(1, share) });
      if (open === 0) conclude();
    };

    const conclude = () => {
      if (!spec.last || concluded || undone) {
        finish();
        return;
      }
      concluded = true;
      open++;
      queue.enqueue<boolean>({
        label: spec.label,
        run: spec.last,
        onDone: (undoable) => {
          if (!undoable) journal.length = 0;
          settle();
        },
        onFail: settle,
        onCancel: settle,
      });
    };

    const names = (chunk: Chunk) => chunk.groups.map((group) => group.name);

    const enqueue = (chunk: Chunk) => {
      open++;
      host.hide(names(chunk));
      const id: number = queue.enqueue<unknown>({
        label: `${spec.verb} ${chunk.decides > 0 ? `${chunk.decides} ${chunk.decides === 1 ? noun.one : noun.many}` : `${chunk.files} photos`}`,
        run: () => host.exec<unknown>(chunk.command),
        onDone: (answer) => {
          queued.delete(id);
          journal.push(...journalOf(answer));
          const left = new Set(leftOf(answer));
          const whole = chunk.groups.filter((group) => !left.has(group.path));
          decided.push(...whole);
          for (const group of chunk.touched) touched.set(group.name, group);
          host.remove(whole.map((group) => group.name));
          host.show(names(chunk));
          host.reread([...chunk.groups.filter((group) => left.has(group.path)), ...chunk.touched].map((group) => group.path));
          const kept = whole.length === chunk.groups.length;
          tally.groups += chunk.decides - (chunk.groups.length - whole.length);
          tally.files += kept ? chunk.files : whole.reduce((sum, group) => sum + (group.memberCount ?? 0), 0);
          spec.answered?.(answer);
          if (!stopping && !followed) {
            followed = true;
            for (const next of spec.then?.(answer) ?? []) enqueue(next);
          }
          settle();
        },
        onFail: (error) => {
          queued.delete(id);
          queue.dismiss(id);
          failures++;
          firstError ||= error.message;
          const partial = partialAnswer(error);
          if (partial) spec.answered?.(partial);
          host.show(names(chunk));
          host.reread([...chunk.groups, ...chunk.touched].map((group) => group.path));
          settle();
        },
        onCancel: () => {
          queued.delete(id);
          host.show(names(chunk));
          settle();
        },
      });
      queued.add(id);
    };

    const cancel = (): boolean => {
      if (queued.size === 0) return false;
      // Said before the calls are let go, which may end the run at once.
      stopping = true;
      let any = false;
      for (const id of [...queued]) any = queue.cancel(id) || any;
      if (open > 0) toast.update({ message: `${progressed()} · stopping after the one in flight`, action: null });
      return any;
    };

    const spent = () => undone || (open === 0 && journal.length === 0);

    const undoAll = () => {
      if (spent()) return;
      undone = true;
      cancel();
      // Behind whatever the run still has in flight, so what it answers is known by then.
      queue.enqueue<void>({
        label: `Undoing: ${spec.label}`,
        run: async () => {
          const groups = [...decided, ...touched.values()];
          const commands = undoCommands(journal);
          const progress = host.progress({ message: `Undoing: ${spec.label}`, progress: 0 });
          const failed: string[] = [];
          for (const [at, command] of commands.entries()) {
            try {
              const answer = await host.exec<{ failed?: { reason: string }[] }>(command);
              for (const failure of answer.failed ?? []) failed.push(failure.reason);
            } catch (error) {
              failed.push(error instanceof Error ? error.message : String(error));
            }
            progress.update({ progress: (at + 1) / commands.length });
          }
          host.reread(groups.map((group) => group.path));
          host.changed();
          progress.finish(
            failed.length > 0
              ? { message: `Undone in part: ${failed[0]}${failed.length > 1 ? ` (and ${failed.length - 1} more)` : ''}`, color: 'yellow' }
              : { message: `Undone: ${spec.label}`, color: 'green' },
          );
        },
      });
    };

    for (const chunk of spec.chunks) enqueue(chunk);
    if (spec.chunks.length === 0) finish();
    return {
      label: spec.label,
      cancel,
      undoAll,
      undone: (ids) => {
        const left = journal.filter((id) => !ids.includes(id));
        journal.splice(0, journal.length, ...left);
      },
      spent,
    };
  };
}
