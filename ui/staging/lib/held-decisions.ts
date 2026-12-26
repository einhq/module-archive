/**
 * The decisions about one category's duplicate sets (`createDuplicateDecisions`), held apart from
 * the category's page: leaving the page during a bulk run hands the run to a progress message with
 * Stop, and coming back takes it over again. Pure: the hook `useDuplicateDecisions` keeps one per
 * category.
 */
import { createDuplicateDecisions, type DuplicateDecisionHost, type DuplicateDecisions, type DuplicateDecisionState } from './duplicate-decisions.ts';
import { bulkLine, bulkPercent } from './duplicate-sets.ts';

/** What a progress message says and offers; `action: null` takes its button away. */
type Progress = { message: string; progress: number; action?: { label: string; onClick: () => void } | null };

type HeldDecisionsHost = Pick<DuplicateDecisionHost, 'scope' | 'exec' | 'say' | 'changed'> & {
  queue: DuplicateDecisionHost['queue'] & { backlog: () => number };
  /** Raise a progress message. */
  progress: (progress: Progress & { action: { label: string; onClick: () => void } }) => { update: (change: Progress) => void; dismiss: () => void };
};

export type HeldDecisions = {
  decisions: DuplicateDecisions;
  state: () => DuplicateDecisionState;
  /** Be told whenever the state is another; returns the unsubscribe. */
  subscribe: (listener: () => void) => () => void;
  /**
   * The category's page is on screen; returns how to say it was left. It is the same visit as the
   * last when something is still waiting or running.
   */
  visit: () => () => void;
};

export function holdDecisions({ scope, queue, exec, say, changed, progress }: HeldDecisionsHost): HeldDecisions {
  let state: DuplicateDecisionState = { bulk: null, hidden: new Set() };
  const listeners = new Set<() => void>();
  /** The visit whose page is on screen. */
  let page: symbol | null = null;
  /** The message that follows the run while no page does. */
  let message: ReturnType<HeldDecisionsHost['progress']> | null = null;

  const follow = () => {
    const { bulk } = state;
    if (page || !bulk) {
      message?.dismiss();
      message = null;
      return;
    }
    const says = { message: bulkLine(bulk), progress: bulkPercent(bulk.dropped, bulk.remaining) / 100 };
    if (!message) message = progress({ ...says, action: { label: 'Stop', onClick: () => decisions.stopBulk() } });
    if (bulk.stopping) message.update({ ...says, message: `${says.message} · stopping…`, action: null });
    else message.update(says);
  };

  const decisions = createDuplicateDecisions({
    scope,
    queue,
    exec,
    say,
    changed,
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
    visit: () => {
      if (queue.backlog() === 0) decisions.newVisit();
      const visit = Symbol();
      page = visit;
      follow();
      return () => {
        // The next visit may have begun already.
        if (page !== visit) return;
        page = null;
        follow();
      };
    },
  };
}
