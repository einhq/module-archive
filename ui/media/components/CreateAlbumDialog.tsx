import { DetailsAndAccess, Dialog, DialogActions, NewAccessFields, TablerIcon } from '@ein/ui/components';
import { Alert, Button } from '@mantine/core';
import { NewAlbumFields } from './NewAlbumFields.tsx';
import { type AlbumSetup, type AlbumStart, useAlbumDraft } from '../hooks/useAlbumDraft.ts';

type Props = {
  /** What the album starts from, and how many pictures it gets; null keeps the dialog closed. The same object while it is open. */
  group: AlbumStart & { count?: number } | null;
  /** What it is made of, when that is not photos in staging alone. */
  subtitle?: string;
  /** What becomes of the photos, said under the name. */
  hint?: string;
  /** The album is being made. */
  busy?: boolean;
  /** Why it could not be made. */
  error?: string | null;
  onClose: () => void;
  onConfirm: (setup: AlbumSetup) => void;
};

/**
 * Create album on a group or on pictures: everything about the library album it becomes, starting
 * from a suggested or typed name and, when known, the pictures' days. The album's path is
 * made from the name confirmed here.
 */
export function CreateAlbumDialog({ group, subtitle, hint = 'The photos leave staging for the new album.', busy = false, error, onClose, onConfirm }: Props) {
  const draft = useAlbumDraft(group);
  const { setup } = draft;
  const count = group?.count;

  return (
    <Dialog
      opened={group !== null}
      onClose={() => !busy && onClose()}
      title='Create album'
      subtitle={subtitle ?? (count !== undefined ? `${count.toLocaleString()} ${count === 1 ? 'photo' : 'photos'} from staging` : undefined)}
      icon='photo-plus'
      pattern='album'
      size='lg'
      onSubmit={() => setup && !busy && onConfirm(setup)}
    >
      <DetailsAndAccess access={<NewAccessFields access={draft.access} />}>
        <NewAlbumFields draft={draft} nameHint={hint} />
      </DetailsAndAccess>
      {error && <Alert color='red' variant='light' mt='sm' icon={<TablerIcon name='alert-circle' size={16} />}>{error}</Alert>}
      <DialogActions>
        <Button variant='default' onClick={onClose} disabled={busy}>Cancel</Button>
        <Button type='submit' disabled={!setup} loading={busy}>Create album</Button>
      </DialogActions>
    </Dialog>
  );
}
