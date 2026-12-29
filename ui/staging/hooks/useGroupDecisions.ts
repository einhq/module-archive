import { createGuardedCommandQueue } from '@ein/ui/hooks';
import { forgetMediaSet } from '@ein/ui/lib';
import { dismissToast, execCommand, notify, notifyProgress } from '@ein/ui/signals';
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { createGroupDecisions, type GroupDecisions } from '../lib/group-decisions.ts';
import type { TakeoutRow } from '../lib/takeout-rows.ts';
import type { DecisionRow } from '../lib/selection-command.ts';
import type { GroupRow } from './useGroupIndex.ts';
import { refreshStagingStatus } from './useStagingStatus.ts';

export type GroupDecisionsHandle<G extends DecisionRow = GroupRow> = GroupDecisions<G> & {
  /** Say something in place of the message before it, with Undo when it can be undone. */
  say: (message: string, undo?: () => void, color?: 'red' | 'yellow' | 'green') => void;
  /** The category's numbers changed: they are read again once a run of decisions has rested. */
  changed: () => void;
  /** Be told whenever something waits, runs or ends; returns the unsubscribe. */
  subscribeBacklog: (listener: () => void) => () => void;
  /** How many decisions wait or run. */
  backlog: () => number;
};

type Held<G extends DecisionRow> = GroupDecisionsHandle<G> & {
  /** How the category's page reads its numbers again, while it is on screen. */
  page: { refresh: (() => void) | null };
};

/** The category's numbers are asked for again this long after the last decision, once for a run of them. */
const STATUS_AFTER_MS = 5000;

/** The decisions of each category visited since EiN was opened: about its groups, by their directory, and about its Google Photos albums, by its own. */
const groupsHeld = new Map<string, Held<GroupRow>>();
const takeoutsHeld = new Map<string, Held<TakeoutRow>>();

const heldFor = <G extends DecisionRow>(held: Map<string, Held<G>>, albumsPath: string): Held<G> => {
  const known = held.get(albumsPath);
  if (known) return known;
  const queue = createGuardedCommandQueue();
  const page: Held<G>['page'] = { refresh: null };
  let toast: number | null = null;
  let timer: number | undefined;
  const say: Held<G>['say'] = (message, undo, color) => {
    if (toast !== null) dismissToast(toast);
    toast = notify({ message, ...(color ? { color } : {}), ...(undo ? { action: { label: 'Undo', onClick: undo } } : {}) });
  };
  const changed = () => {
    globalThis.clearTimeout(timer);
    timer = globalThis.setTimeout(() => (page.refresh ?? refreshStagingStatus)(), STATUS_AFTER_MS);
  };
  const made: Held<G> = {
    ...createGroupDecisions<G>({ albumsPath, queue, exec: execCommand, progress: notifyProgress, say, forget: forgetMediaSet, changed }),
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
export const useGroupDecisions = (albumsPath: string, refresh: () => void): GroupDecisionsHandle => useHeld(groupsHeld, albumsPath, refresh);

/** The decisions about the Google Photos albums of the category at `categoryPath`, kept as its groups' are. */
export const useTakeoutDecisions = (categoryPath: string, refresh: () => void): GroupDecisionsHandle<TakeoutRow> => useHeld(takeoutsHeld, categoryPath, refresh);

function useHeld<G extends DecisionRow>(held: Map<string, Held<G>>, path: string, refresh: () => void): GroupDecisionsHandle<G> {
  const decisions = heldFor(held, path);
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

/** What a tab draws of `decisions`: the groups pending, those that failed, and how many decisions wait or run. */
export function useGroupDecisionState<G extends DecisionRow>(decisions: GroupDecisionsHandle<G>) {
  const state = useSyncExternalStore(decisions.subscribe, decisions.state);
  const backlog = useSyncExternalStore(decisions.subscribeBacklog, decisions.backlog);
  return { ...state, backlog };
}
