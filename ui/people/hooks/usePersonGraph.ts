import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { execCommand } from '@ein/ui/signals';
import { FamilyGraph, shq } from '@ein/ui/lib';
import type { FamilyDirection } from '@ein/ui/components';
import { collapseFamilyNodes, type FamilyExpansion, mergeFamilyNodes, replayFamilyExpansions } from '../lib/family-graph.ts';
import type { FamilyNode, GraphResponse } from '@archive/people/api';

type UsePersonGraphResult = {
  graph: FamilyGraph | null;
  loading: boolean;
  error: Error | null;
  /** Pull in the generation above or below `path` and merge it in. */
  expand: (path: string, direction: FamilyDirection) => void;
  /** Take an expand back off: the people it brought in and everything grown from them. */
  collapse: (path: string, direction: FamilyDirection) => void;
  /**
   * Expand the person's own line as far as it goes: up from them and their ancestors, down from them
   * and their descendants, round after round, and never sideways into another branch.
   */
  expandAll: () => void;
  /** Take every expand back off: the tree as it opened, parents and children round the person. */
  collapseAll: () => void;
  /** Paths each direction has been expanded from — a card offers to collapse those, not to expand them again. */
  expanded: Readonly<Record<FamilyDirection, ReadonlySet<string>>>;
  /** Currently fetching from this path that way, so its card can say so. */
  expanding: { path: string; direction: FamilyDirection } | null;
  /** Re-read everything, keeping the expansions whose cards are still on the tree — after an edit. */
  refetch: () => void;
  /** Hand the tree as it is to the next one opened on `path`, a person in it. */
  carry: (path: string) => void;
};

type Held = { nodes: Record<string, FamilyNode>; expansions: FamilyExpansion[] };

const NOTHING: Held = { nodes: {}, expansions: [] };

/**
 * A tree handed to the next one opened on `root`, from a click on that person's name in it: the
 * people it held and the expands that brought them. Taken once, and only soon after.
 */
let carried: { root: string; held: Held; at: number } | null = null;
const CARRY_MS = 10_000;
const carriedFor = (root: string | null): Held | null =>
  root && carried && carried.root === root && carried.held.nodes[root] && Date.now() - carried.at < CARRY_MS ? carried.held : null;

/** What the opening view shows: enough to recognise the shape, little enough to read. */
const INITIAL_UP = 2;
const INITIAL_DOWN = 2;
/** Where expanding everything stops: a tree this big is past reading, and every round is an exec per card. */
const EXPAND_ALL_PEOPLE = 500;
/** How many cards' slices expanding everything asks for at once. */
const EXPAND_ALL_BATCH = 8;

/** `root` and everyone reached from them by `edge` alone, among the people held. */
const lineOf = (nodes: Record<string, FamilyNode>, root: string, edge: 'parents' | 'children'): Set<string> => {
  const line = new Set([root]);
  const queue = [root];
  while (queue.length > 0) {
    for (const next of nodes[queue.pop()!]?.[edge] ?? []) {
      if (line.has(next) || !nodes[next]) continue;
      line.add(next);
      queue.push(next);
    }
  }
  return line;
};

/** One generation from `path` the way it is expanded. */
const sliceCommand = (path: string, direction: FamilyDirection): string =>
  `person-graph ${shq(path)} --up ${direction === 'up' ? 1 : 0} --down ${direction === 'down' ? 1 : 0}`;

/**
 * The family around one person, grown a generation at a time and folded back the same way.
 *
 * The whole graph is never fetched: a corpus reaching back to the 1600s would
 * arrive as a payload nobody can read and a drawing nobody can scan. Expanding a
 * card asks `person-graph` again rooted *there*, one generation the way it was
 * expanded, and merges the answer, so the command stays stateless and each
 * click costs one exec. Each expand remembers who it brought in, which is what
 * collapsing it takes off again, and what a refetch asks for again.
 *
 * Slices accumulate through `mergeFamilyNodes`, which unions the edges rather
 * than replacing them — see there for why replacing detaches rows that are
 * already on screen.
 */
export function usePersonGraph(rootPath: string | null): UsePersonGraphResult {
  // A page opened from a name in a tree draws that tree at once, so its person stays where they were.
  const [held, setHeld] = useState<Held>(() => carriedFor(rootPath) ?? NOTHING);
  const [expanding, setExpanding] = useState<{ path: string; direction: FamilyDirection } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  // The expands a refetch replays; a new root starts from the opening slice alone.
  const replay = useRef<{ root: string | null; expansions: FamilyExpansion[] }>({ root: null, expansions: [] });
  replay.current = { root: replay.current.root, expansions: held.expansions };
  // What the rounds of expanding everything read and fold into between renders.
  const heldNow = useRef<Held>(held);
  heldNow.current = held;
  /** The opening slice the tree was last read from, which collapsing everything goes back to. */
  const opening = useRef<Record<string, FamilyNode>>({});

  useEffect(() => {
    if (!rootPath) {
      setHeld(NOTHING);
      return;
    }

    // Handed a tree, it keeps it, its expands included, and adds the person's own opening slice.
    const handed = carriedFor(rootPath);
    carried = null;
    if (handed) setHeld(handed);
    const expansions = handed ? [] : replay.current.root === rootPath ? replay.current.expansions : [];
    replay.current.root = rootPath;
    let cancelled = false;
    (async () => {
      try {
        setLoading(true);
        setError(null);
        if (handed) {
          const answer = await execCommand<GraphResponse>(`person-graph ${shq(rootPath)} --up ${INITIAL_UP} --down ${INITIAL_DOWN}`);
          if (cancelled) return;
          opening.current = answer.nodes ?? {};
          setHeld((current) => ({ nodes: mergeFamilyNodes(current.nodes, answer.nodes ?? {}), expansions: current.expansions }));
          return;
        }
        const [answer, ...slices] = await Promise.all([
          execCommand<GraphResponse>(`person-graph ${shq(rootPath)} --up ${INITIAL_UP} --down ${INITIAL_DOWN}`),
          ...expansions.map((expansion) => execCommand<GraphResponse>(sliceCommand(expansion.path, expansion.direction))),
        ]);
        if (cancelled) return;
        opening.current = answer.nodes ?? {};
        setHeld(replayFamilyExpansions(answer.nodes ?? {}, expansions, slices.map((slice) => slice.nodes ?? {})));
      } catch (err) {
        if (cancelled) return;
        setError(err instanceof Error ? err : new Error(String(err)));
        setHeld(NOTHING);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [rootPath, reloadKey]);

  const expand = useCallback(async (path: string, direction: FamilyDirection) => {
    setExpanding({ path, direction });
    try {
      const answer = await execCommand<GraphResponse>(sliceCommand(path, direction));
      const incoming = answer.nodes ?? {};
      setHeld((current) => ({
        nodes: mergeFamilyNodes(current.nodes, incoming),
        expansions: [...current.expansions, { path, direction, added: Object.keys(incoming).filter((key) => !current.nodes[key]) }],
      }));
    } catch (err) {
      setError(err instanceof Error ? err : new Error(String(err)));
    } finally {
      setExpanding(null);
    }
  }, []);

  const collapse = useCallback((path: string, direction: FamilyDirection) => {
    if (!rootPath) return;
    setHeld((current) => collapseFamilyNodes(rootPath, current.nodes, current.expansions, path, direction));
  }, [rootPath]);

  const expandAll = useCallback(async () => {
    const root = replay.current.root;
    setLoading(true);
    try {
      while (Object.keys(heldNow.current.nodes).length < EXPAND_ALL_PEOPLE) {
        const current = heldNow.current;
        const done = (direction: FamilyDirection) => new Set(current.expansions.filter((expansion) => expansion.direction === direction).map((expansion) => expansion.path));
        const up = done('up');
        const down = done('down');
        if (!root || !current.nodes[root]) break;
        // Up only from the person's ancestors, down only from their descendants, where a card's
        // bulge offers more: never down from an ancestor into an aunt's family, nor up from a
        // grandchild's partner into theirs.
        const ancestors = lineOf(current.nodes, root, 'parents');
        const descendants = lineOf(current.nodes, root, 'children');
        const wanted = [
          ...[...ancestors].filter((path) => !up.has(path) && current.nodes[path].parentCount > current.nodes[path].parents.length)
            .map((path) => ({ path, direction: 'up' as const })),
          ...[...descendants].filter((path) => !down.has(path) && current.nodes[path].childCount > current.nodes[path].children.length)
            .map((path) => ({ path, direction: 'down' as const })),
        ];
        if (wanted.length === 0) break;
        const answers: GraphResponse[] = [];
        for (let i = 0; i < wanted.length; i += EXPAND_ALL_BATCH) {
          answers.push(...await Promise.all(wanted.slice(i, i + EXPAND_ALL_BATCH).map((w) => execCommand<GraphResponse>(sliceCommand(w.path, w.direction)))));
        }
        // Another person opened meanwhile: this round's answers are theirs no longer.
        if (replay.current.root !== root) return;
        let next = heldNow.current;
        answers.forEach((answer, index) => {
          const incoming = answer.nodes ?? {};
          next = {
            nodes: mergeFamilyNodes(next.nodes, incoming),
            expansions: [...next.expansions, { ...wanted[index], added: Object.keys(incoming).filter((key) => !next.nodes[key]) }],
          };
        });
        heldNow.current = next;
        setHeld(next);
      }
    } catch (err) {
      setError(err instanceof Error ? err : new Error(String(err)));
    } finally {
      setLoading(false);
    }
  }, []);

  const collapseAll = useCallback(() => setHeld({ nodes: opening.current, expansions: [] }), []);

  const refetch = useCallback(() => setReloadKey((key) => key + 1), []);

  const carry = useCallback((path: string) => {
    carried = { root: path, held: heldNow.current, at: Date.now() };
  }, []);

  const expanded = useMemo(() => ({
    up: new Set(held.expansions.filter((expansion) => expansion.direction === 'up').map((expansion) => expansion.path)),
    down: new Set(held.expansions.filter((expansion) => expansion.direction === 'down').map((expansion) => expansion.path)),
  }), [held.expansions]);

  // `person-graph`'s nodes handed to the kit's tree as its own `FamilyGraph`: the two shapes are
  // kept apart on purpose, and this assignment is what checks they still agree.
  const nodes = held.nodes;
  const graph = useMemo(() => (rootPath && nodes[rootPath] ? { root: rootPath, nodes } : null), [rootPath, nodes]);

  return {
    graph,
    loading,
    error,
    expand: useCallback((path: string, direction: FamilyDirection) => void expand(path, direction), [expand]),
    collapse,
    expandAll: useCallback(() => void expandAll(), [expandAll]),
    collapseAll,
    expanded,
    expanding,
    refetch,
    carry,
  };
}
