import { type ReactNode, useState } from 'react';
import type { AlbumAddResult, AlbumUndoResult } from '@archive/media/api';
import type { StagingUndoResult } from '@archive/staging/api';
import { SelectionActionButton, TablerIcon, useSelectionBar } from '@ein/ui/components';
import { useAccessIds } from '@ein/ui/hooks';
import { countOf, shq, writesNothing } from '@ein/ui/lib';
import { closeLightboxWithoutReturn, currentMediaItem, execCommand, mediaRestored, notify } from '@ein/ui/signals';
import { ALBUM_PUTS, type AlbumPut, albumPutsFor, noteOf } from '../lib/album-put.ts';
import { mediaMoved } from '../signals/album.ts';
import { type AlbumChoice, AlbumPickerDialog } from './AlbumPickerDialog.tsx';

/**
 * Put the selected files in an album (`AlbumPickerDialog`): one that is there, or a new one made
 * with the name typed (`album add --create`). Library files are linked, so they stay where they are
 * and may be in other albums too. With a staged file selected there are two buttons: one moves the
 * staged files into the album out of their private inbox, so the lists showing them drop them, the
 * other links them and leaves them there (`album add --link`). With `linkOnly` the first is left
 * out, for a page with a move of its own. A toast says where they went and
 * offers Undo, which unlinks the links and undoes the staged files' move through the staging
 * journal (`staging undo`), or for a new album the whole step (`album undo`), the album included.
 *
 * The guest, who may change no album and make none, is not offered the action.
 */
export function AddToAlbumAction({ paths, linkOnly = false, onDone }: { paths: string[]; linkOnly?: boolean; onDone?: () => void }) {
  const access = useAccessIds();
  if (writesNothing(access)) return null;
  return albumPutsFor(paths)
    .filter((put) => !(linkOnly && put === 'move'))
    .map((put) => <AlbumPutButton key={put} put={put} paths={paths} onDone={onDone} />);
}

function AlbumPutButton({ put, paths, onDone }: { put: AlbumPut; paths: string[]; onDone?: () => void }) {
  const { reportError } = useSelectionBar();
  const { open, dialog } = useAddToAlbum(put, paths, reportError, onDone);
  return (
    <>
      <SelectionActionButton icon={<TablerIcon name={ALBUM_PUTS[put].icon} size={14} />} onClick={open} disabled={paths.length === 0}>
        {ALBUM_PUTS[put].label}
      </SelectionActionButton>
      {dialog}
    </>
  );
}

/**
 * The album picker for one way of putting `paths` in an album, and what it does once one is picked, for a control of the caller's own
 * to open: `open` shows the picker, `opened` says it is up, `dialog` is to be rendered. An Undo
 * that fails goes to `reportError`.
 */
export function useAddToAlbum(
  put: AlbumPut,
  paths: string[],
  reportError: (message: string) => void,
  onDone?: () => void,
): { open: () => void; opened: boolean; dialog: ReactNode } {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const addTo = async ({ path, title, create }: AlbumChoice) => {
    setBusy(true);
    setError(null);
    try {
      const result = await execCommand<AlbumAddResult>(
        `album add ${shq(path)} ${paths.map(shq).join(' ')}${put === 'link' ? ' --link' : ''}${create ? ` --create --name ${shq(title)}` : ''}`,
      );
      setOpen(false);
      onDone?.();
      const links = result.added.map((entry) => entry.link);
      const moved = result.moved;
      if (moved.length > 0) {
        const gone = moved.map((entry) => entry.path);
        if (currentMediaItem.value && gone.includes(currentMediaItem.value.path)) closeLightboxWithoutReturn();
        mediaMoved.value = { paths: gone, at: Date.now() };
      }
      const undo = async () => {
        if (result.created) {
          const { failed } = await execCommand<AlbumUndoResult>(`album undo ${shq(result.album)}`);
          if (moved.length > 0) mediaRestored.value = { paths: moved.map((entry) => entry.path), at: Date.now() };
          if (failed.length > 0) reportError(`${failed.length} could not be taken back: ${failed[0].error}`);
          return;
        }
        if (links.length > 0) await execCommand(`rm ${links.map(shq).join(' ')}`);
        if (result.journal && result.journal.length > 0) {
          await execCommand<StagingUndoResult>(`staging undo ${result.journal.map(shq).join(' ')}`);
          mediaRestored.value = { paths: moved.map((entry) => entry.path), at: Date.now() };
        }
      };
      const notes = [
        moved.length ? `${moved.length} moved out of staging` : '',
        result.already.length ? `${result.already.length} already there` : '',
      ].filter(Boolean);
      notify({
        message: `${links.length + moved.length} ${put === 'link' ? 'linked' : 'added'} to ${title}${notes.length ? `, ${notes.join(', ')}` : ''}`,
        color: 'green',
        action: links.length + moved.length > 0 ? { label: 'Undo', onClick: () => void undo().catch((err) => reportError(String(err))) } : undefined,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return {
    open: () => setOpen(true),
    opened: open,
    dialog: (
      <AlbumPickerDialog
        opened={open}
        title={ALBUM_PUTS[put].title}
        subtitle={countOf(paths.length, 'file', 'files')}
        icon={ALBUM_PUTS[put].icon}
        note={noteOf(put, paths)}
        busy={busy}
        error={error}
        onClose={() => setOpen(false)}
        onPick={(choice) => void addTo(choice)}
      />
    ),
  };
}
