import { useEffect, useRef } from 'react';

/**
 * While `active`, Escape runs `close` and goes no further: for a card or a dialog over the
 * lightbox, which answers Escape too, from a listener the re-render closing the layer above it
 * reaches before the key does. So the key is taken at the window, first. An open dropdown keeps
 * its own Escape.
 */
export function useEscapeCloses(active: boolean, close: () => void): void {
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    if (!active) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || (event.target as Element | null)?.getAttribute?.('data-mantine-stop-propagation') === 'true') return;
      event.preventDefault();
      event.stopImmediatePropagation();
      closeRef.current();
    };
    globalThis.addEventListener('keydown', onKeyDown, true);
    return () => globalThis.removeEventListener('keydown', onKeyDown, true);
  }, [active]);
}
