import type { TrashPutResult } from '@ein/api';
import { forgetAspect, shq } from '@ein/ui/lib';
import { albumMediaList, currentMediaIndex, execCommand, type MediaItem, mediaRestored, notify } from '@ein/ui/signals';
import { batch } from '@preact/signals-react';
import { type LightboxPlace, withItemBack, withoutItem } from '../lib/lightbox-list.ts';
import { mediaMoved } from './album.ts';

const reportFailure = (err: unknown) => notify({ message: err instanceof Error ? err.message : String(err), color: 'red' });

const showPlace = ({ list, index }: LightboxPlace) =>
  batch(() => {
    albumMediaList.value = list;
    currentMediaIndex.value = index;
  });

/**
 * Take the file the lightbox shows out of the list it is in, as the selection bar's Delete does:
 * one that lives there goes to the reader's trash, one an album only links loses that link. The
 * lightbox goes on to the next, or `close`s when none is left. Nothing is lost, so nothing asks
 * first: the toast's Undo puts the file back, and shows it while the lightbox still walks the list.
 */
export async function removeShown(item: MediaItem, close: () => void): Promise<void> {
  const { path, memberPath } = item;
  let undo: string;
  try {
    if (memberPath) {
      await execCommand(`rm ${shq(memberPath)}`);
      undo = `ln -s ${shq(path)} ${shq(memberPath)}`;
    } else {
      const { entries } = await execCommand<TrashPutResult>(`trash put ${shq(path)}`);
      forgetAspect(path);
      undo = `trash restore ${entries.map((entry) => shq(entry.id)).join(' ')}`;
    }
  } catch (err) {
    reportFailure(err);
    return;
  }

  const original = albumMediaList.peek();
  if (currentMediaIndex.peek() >= 0) {
    const place = withoutItem({ list: original, index: currentMediaIndex.peek() }, path);
    if (place.index < 0) close();
    else showPlace(place);
  }
  mediaMoved.value = { paths: [path], at: Date.now() };

  notify({
    message: memberPath ? `${item.name} taken out of this album` : `${item.name} moved to the trash`,
    action: {
      label: 'Undo',
      onClick: async () => {
        try {
          await execCommand(undo);
          const place = currentMediaIndex.peek() >= 0 ? withItemBack(albumMediaList.peek(), original, item) : null;
          if (place) showPlace(place);
          mediaRestored.value = { paths: [path], at: Date.now() };
        } catch (err) {
          reportFailure(err);
        }
      },
    },
  });
}
