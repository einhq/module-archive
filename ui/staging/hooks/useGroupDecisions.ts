import { createGuardedCommandQueue } from '@ein/ui/hooks';
import { forgetMediaSet } from '@ein/ui/lib';
import { dismissToast, execCommand, notify, notifyProgress } from '@ein/ui/signals';
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { createGroupDecisions, type GroupDecisions } from '../lib/group-decisions.ts';
import type { GroupRow } from './useGroupIndex.ts';
import { refreshStagingStatus } from './useStagingStatus.ts';

export type GroupDecisionsHandle = GroupDecisions<GroupRow> & {
  /** Say something in place of the message before it, with Undo when it can be undone. */
  say: (message: string, undo?: () => void, color?: 'red' | 'yellow' | 'green') => void;
  /** The category's numbers changed: they are read again once a run of decisions has rested. */
  changed: () => void;
  /** Be told whenever something waits, runs or ends; returns the unsubscribe. */
  subscribeBacklog: (listener: () => void) => () => void;
  /** How many decisions wait or run. */
  backlog: () => number;
};

type Held = GroupDecisionsHandle & {
  /** How the category's page reads its numbers again, while it is on screen. */
  page: { refresh: (() => void) | null };
};

/** The category's numbers are asked for again this long after the last decision, once for a run of them. */
const STATUS_AFTER_MS = 5000;

/** The decisions of each category visited since EiN was opened, by the directory of its groups. */
const held = new Map<string, Held>();

const heldFor = (albumsPath: string): Held => {
  const known = held.get(albumsPath);
  if (known) return known;
  const queue = createGuardedCommandQueue();
  const page: Held['page'] = { refresh: null };
  let toast: number | null = null;
  let timer: number | undefined;
  const say: Held['say'] = (message, undo, color) => {
    if (toast !== null) dismissToast(toast);
    toast = notify({ message, ...(color ? { color } : {}), ...(undo ? { action: { label: 'Undo', onClick: undo } } : {}) });
  };
  const changed = () => {
    globalThis.clearTimeout(timer);
    timer = globalThis.setTimeout(() => (page.refresh ?? refreshStagingStatus)(), STATUS_AFTER_MS);
  };
  const made: Held = {
    ...createGroupDecisions<GroupRow>({ albumsPath, queue, exec: execCommand, progress: notifyProgress, say, forget: forgetMediaSet, changed }),
    say,
    changed,
    subscribeBacklog: queue.subscribe,
    backlog: queue.backlog,
    page,
  };
  held.set(albumsPath, made);
  return made;
};

/**
 * The decisions about the groups in `albumsPath`, for the page of their category, which `refresh`
 * reads the numbers of again. They belong to the category (`createGroupDecisions`): what waits or
 * runs goes on when the Sort tab or the page is left, and is the tab's again on return. The same
 * object as long as EiN is open; the Sort tab follows its state.
 */
export function useGroupDecisions(albumsPath: string, refresh: () => void): GroupDecisionsHandle {
  const decisions = heldFor(albumsPath);
  const latest = useRef(refresh);
  latest.current = refresh;
  useEffect(() => {
    const mine = () => latest.current();
    decisions.page.refresh = mine;
    decisions.visit();
    return () => {
      if (decisions.page.refresh === mine) decisions.page.refresh = null;
    };
  }, [decisions]);
  return decisions;
}

/** What the Sort tab draws of `decisions`: the groups pending, those that failed, and how many decisions wait or run. */
export function useGroupDecisionState(decisions: GroupDecisionsHandle) {
  const state = useSyncExternalStore(decisions.subscribe, decisions.state);
  const backlog = useSyncExternalStore(decisions.subscribeBacklog, decisions.backlog);
  return { ...state, backlog };
}
