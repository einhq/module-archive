/**
 * The decisions about one category's copies and look-alikes (`createDuplicateDecisions`), held
 * apart from the category's page: what waits or runs while no open tab lists it is followed by one
 * progress message, with Stop. Pure: the hook `useDuplicateDecisions` keeps one per category.
 */
import { createDuplicateDecisions, type DuplicateDecisionHost, type DuplicateDecisions, type DuplicateDecisionState } from './duplicate-decisions.ts';

/** What a progress message says and offers; `action: null` takes its button away. */
type Progress = { message: string; progress: number; action?: { label: string; onClick: () => void } | null };

type HeldDecisionsHost = Omit<DuplicateDecisionHost, 'update'> & {
  /** Raise a progress message. */
  progress: (progress: Progress & { action: { label: string; onClick: () => void } }) => { update: (change: Progress) => void; dismiss: () => void };
};

export type HeldDecisions = {
  decisions: DuplicateDecisions;
  state: () => DuplicateDecisionState;
  /** Be told whenever the state is another; returns the unsubscribe. */
  subscribe: (listener: () => void) => () => void;
};

export function holdDecisions({ progress, ...host }: HeldDecisionsHost): HeldDecisions {
  let state: DuplicateDecisionState = { decisions: new Map(), away: null, reads: 0 };
  const listeners = new Set<() => void>();
  let message: ReturnType<HeldDecisionsHost['progress']> | null = null;

  const follow = () => {
    const { away } = state;
    if (!away) {
      message?.dismiss();
      message = null;
      return;
    }
    const line = `Removing ${away.what}: ${away.dropped.toLocaleString()} of ${away.files.toLocaleString()}`;
    const says = { message: line, progress: away.dropped / away.files };
    message ??= progress({ ...says, action: { label: 'Stop', onClick: () => decisions.stopAll() } });
    message.update(away.stopping ? { ...says, message: `${line}, stopping…`, action: null } : says);
  };

  const decisions = createDuplicateDecisions({
    ...host,
    update: (next) => {
      state = next;
      follow();
      for (const listener of listeners) listener();
    },
  });

  return {
    decisions,
    state: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
