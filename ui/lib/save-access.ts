import type { NodeAccess } from '@ein/ui/hooks';
import { notify } from '@ein/ui/signals';

/**
 * The last thing an Edit dialog saves: who has access to the node that was at `from` and, since its
 * path follows its name, is at `now` once the rest is saved. When that fails for one that moved,
 * nothing is left at the path the dialog is of, so it closes on what was saved and the reader is
 * told; for one that did not move it throws, and the dialog stays.
 */
export async function saveAccess(access: NodeAccess, from: string, now: string): Promise<void> {
  try {
    await access.saveAndClose(now);
  } catch (error) {
    if (now === from) throw error;
    notify({ message: `Saved, but not who has access: ${error instanceof Error ? error.message : String(error)}`, color: 'yellow' });
  }
}
