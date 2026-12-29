import { dialogPath, isLightboxOpen } from '@ein/ui/signals';
import { type RefObject, useEffect, useRef } from 'react';
import { keysAllowed, type KeyTarget } from '../lib/triage-keys.ts';

/** A held key acts at most this often. */
const REPEAT_MS = 120;

/**
 * A staging tab's keys, while `enabled`: what `match` says a key does is acted on through `act`.
 * One listener, on the window in the capture phase: it runs before a dialog's own Escape, which
 * Mantine also takes at the window, so the guard still sees open a dialog that the same key
 * closes. `modalOpen` says whether one of the page's own dialogs is open.
 */
export function usePageKeys<A>(enabled: boolean, match: (event: KeyboardEvent) => A | undefined, act: (action: A) => void, modalOpen: RefObject<boolean>): void {
  const actRef = useRef(act);
  actRef.current = act;
  const matchRef = useRef(match);
  matchRef.current = match;

  useEffect(() => {
    if (!enabled) return;
    let lastRepeat = 0;
    const onKey = (event: KeyboardEvent) => {
      const context = { lightboxOpen: isLightboxOpen.peek(), dialogOpen: dialogPath.peek() !== null, modalOpen: modalOpen.current === true };
      if (!keysAllowed(event.target as KeyTarget | null, context, event.key)) return;
      const action = matchRef.current(event);
      if (action === undefined) return;
      event.preventDefault();
      if (event.repeat) {
        const now = performance.now();
        if (now - lastRepeat < REPEAT_MS) return;
        lastRepeat = now;
      }
      actRef.current(action);
    };
    globalThis.addEventListener('keydown', onKey, { capture: true });
    return () => globalThis.removeEventListener('keydown', onKey, { capture: true });
  }, [enabled, modalOpen]);
}
