/**
 * The keys of the Duplicates and Look-alikes tabs, and of looking through look-alikes one by one,
 * each in one table: what a listener acts on and what the `?` overlay lists are both read from it.
 * Pure, so the tables are tested without a page.
 */
import { keyHelp, type KeyPress, parseKeys } from './triage-keys.ts';

type KeyEntry<A extends string> = { keys: string; action: A; label: string };

/** Moving between the rows of either tab, and what can be done to the one the keys are on. */
type RowAction = 'next' | 'previous' | 'apply' | 'open' | 'undo';

/** The place a photo can be kept in, by its rank in the row. */
type PlaceAction = `place-${number}`;

/** On the Duplicates tab. */
export type CopyAction = RowAction | PlaceAction;

/** On the Look-alikes tab. */
export type VersionAction = RowAction | 'through' | 'both';

/** While look-alikes are looked through. */
export type ThroughAction = 'next' | 'previous' | 'flip' | 'flip-back' | 'main' | 'use' | 'both' | 'undo' | 'close';

const MOVES: KeyEntry<RowAction>[] = [
  { keys: 'J', action: 'next', label: 'Next row' },
  { keys: 'K', action: 'previous', label: 'Previous row' },
];
const UNDO: KeyEntry<'undo'> = { keys: 'Z', action: 'undo', label: 'Undo' };

/** Places a digit chooses. */
const PLACES = 5;

export const COPY_KEYS: readonly KeyEntry<CopyAction>[] = [
  ...MOVES,
  { keys: 'Enter', action: 'apply', label: 'Remove the copies of the row' },
  ...Array.from({ length: PLACES }, (_, at): KeyEntry<PlaceAction> => ({ keys: String(at + 1), action: `place-${at}`, label: 'Keep its photos in that folder' })),
  { keys: 'Space', action: 'open', label: 'Show its photos, or hide them' },
  UNDO,
];

export const VERSION_KEYS: readonly KeyEntry<VersionAction>[] = [
  ...MOVES,
  { keys: 'Enter', action: 'apply', label: 'Do what its first button says' },
  { keys: 'L', action: 'through', label: 'Look through its photos one by one' },
  { keys: 'X', action: 'both', label: 'Keep every version of the photo' },
  { keys: 'Space', action: 'open', label: 'Show the photos of a group, or hide them' },
  UNDO,
];

export const THROUGH_KEYS: readonly KeyEntry<ThroughAction>[] = [
  { keys: 'Space', action: 'flip', label: 'Show the other version' },
  { keys: '→', action: 'flip', label: 'Show the other version' },
  { keys: '←', action: 'flip-back', label: 'Show the version before' },
  { keys: 'Enter', action: 'main', label: 'Do what the first button says' },
  { keys: 'U', action: 'use', label: 'Use the staged one in the album' },
  { keys: 'X', action: 'both', label: 'Keep every version' },
  { keys: 'J', action: 'next', label: 'Next photo' },
  { keys: 'S', action: 'next', label: 'Next photo' },
  { keys: 'K', action: 'previous', label: 'Previous photo' },
  { ...UNDO },
  { keys: 'Esc', action: 'close', label: 'Back to the list' },
];

/** The action `table` has for a key pressed; none with Ctrl, Alt or Cmd held. */
export const matchKey = <A extends string>(event: KeyPress, table: readonly KeyEntry<A>[]): A | undefined => {
  if (event.ctrlKey || event.altKey || event.metaKey) return undefined;
  const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
  return table.find((entry) => {
    const bound = parseKeys(entry.keys);
    return bound.key === key && bound.shift === event.shiftKey;
  })?.action;
};

/** The place an action of the Duplicates tab chooses, counted from 0. */
export const placeOf = (action: CopyAction): number | undefined => action.startsWith('place-') ? Number(action.slice('place-'.length)) : undefined;

export const COPY_HELP = keyHelp('Duplicates', COPY_KEYS);
export const VERSION_HELP = keyHelp('Look-alikes', VERSION_KEYS);
export const THROUGH_HELP = keyHelp('Looking through look-alikes', THROUGH_KEYS);
