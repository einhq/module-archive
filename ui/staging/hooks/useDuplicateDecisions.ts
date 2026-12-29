import { createGuardedCommandQueue } from '@ein/ui/hooks';
import { dismissToast, execCommand, notify, notifyProgress } from '@ein/ui/signals';
import { useSyncExternalStore } from 'react';
import type { DuplicateDecisions, DuplicateDecisionState } from '../lib/duplicate-decisions.ts';
import { type HeldDecisions, holdDecisions } from '../lib/held-decisions.ts';
import { refreshStagingStatus } from './useStagingStatus.ts';

export type DuplicateDecisionsHandle = DuplicateDecisions & DuplicateDecisionState;

/** The decisions of each category visited since EiN was opened, by its path. */
const held = new Map<string, HeldDecisions>();

const heldFor = (category: string): HeldDecisions => {
  const known = held.get(category);
  if (known) return known;
  let toast: number | null = null;
  const made = holdDecisions({
    queue: createGuardedCommandQueue(),
    exec: execCommand,
    say: (message, undo, color) => {
      if (toast !== null) dismissToast(toast);
      toast = notify({ message, ...(color ? { color } : {}), ...(undo ? { action: { label: 'Undo', onClick: undo } } : {}) });
    },
    changed: refreshStagingStatus,
    progress: notifyProgress,
  });
  held.set(category, made);
  return made;
};

/**
 * The decisions about the copies and look-alikes of the category at `category`, as they stand.
 * They belong to the category, not to the page that calls this: what waits or runs goes on when the
 * tab or the page is left, in a progress message with Stop, and is its tab's again on return. The
 * staging page open, whichever it is, reads its numbers again as they change.
 */
export function useDuplicateDecisions(category: string): DuplicateDecisionsHandle {
  const { decisions, state, subscribe } = heldFor(category);
  return { ...decisions, ...useSyncExternalStore(subscribe, state) };
}
