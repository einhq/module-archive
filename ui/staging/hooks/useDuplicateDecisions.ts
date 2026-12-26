import { createGuardedCommandQueue } from '@ein/ui/hooks';
import { dismissToast, execCommand, notify, notifyProgress } from '@ein/ui/signals';
import { useEffect, useSyncExternalStore } from 'react';
import type { DuplicateDecisions, DuplicateDecisionState } from '../lib/duplicate-decisions.ts';
import { type HeldDecisions, holdDecisions } from '../lib/held-decisions.ts';
import { refreshStagingStatus } from './useStagingStatus.ts';

export type DuplicateDecisionsHandle = DuplicateDecisions & DuplicateDecisionState & {
  /** How many decisions wait or run. */
  backlog: number;
};

type Held = HeldDecisions & { queue: ReturnType<typeof createGuardedCommandQueue> };

/** The decisions of each category visited since EiN was opened, by its path. */
const held = new Map<string, Held>();

const heldFor = (scope: string): Held => {
  const known = held.get(scope);
  if (known) return known;
  const queue = createGuardedCommandQueue();
  let toast: number | null = null;
  const made = {
    queue,
    ...holdDecisions({
      scope,
      queue,
      exec: execCommand,
      say: (message, undo, color) => {
        if (toast !== null) dismissToast(toast);
        toast = notify({ message, ...(color ? { color } : {}), ...(undo ? { action: { label: 'Undo', onClick: undo } } : {}) });
      },
      changed: refreshStagingStatus,
      progress: notifyProgress,
    }),
  };
  held.set(scope, made);
  return made;
};

/**
 * The decisions about the duplicate sets of the category at `scope`, with the serial queue they
 * run through and the message each ends with. They belong to the category, not to the page that
 * calls this: a run under way goes on when the page is left, in a progress message with Stop, and
 * is the page's again on return (`holdDecisions`). The staging page open, whichever it is, reads its
 * numbers again as they change.
 */
export function useDuplicateDecisions(scope: string): DuplicateDecisionsHandle {
  const { decisions, state, subscribe, visit, queue } = heldFor(scope);
  const now = useSyncExternalStore(subscribe, state);
  useSyncExternalStore(queue.subscribe, queue.items);
  useEffect(() => visit(), [visit]);
  return { ...decisions, ...now, backlog: queue.backlog() };
}
