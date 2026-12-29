import { DetailsAndAccess, Dialog, DialogActions, NewAccessFields } from '@ein/ui/components';
import { Button } from '@mantine/core';
import { NewAlbumFields } from '../../media/components/NewAlbumFields.tsx';
import { type AlbumSetup, type AlbumStart, useAlbumDraft } from '../../media/hooks/useAlbumDraft.ts';

type Props = {
  /** What the album starts from, and how many pictures it gets; null keeps the dialog closed. The same object while it is open. */
  group: AlbumStart & { count?: number } | null;
  /** What it is made of, when that is not photos in staging alone. */
  subtitle?: string;
  /** What becomes of the photos, said under the name. */
  hint?: string;
  onClose: () => void;
  onConfirm: (setup: AlbumSetup) => void;
};

/**
 * Create album (N) on a group, or on the pictures selected in it: everything about the library
 * album it becomes, starting from the suggested name and the pictures' days. The album's path is
 * made from the name confirmed here.
 */
export function CreateAlbumDialog({ group, subtitle, hint = 'The photos leave staging for the new album.', onClose, onConfirm }: Props) {
  const draft = useAlbumDraft(group);
  const { setup } = draft;
  const count = group?.count;

  return (
    <Dialog
      opened={group !== null}
      onClose={onClose}
      title='Create album'
      subtitle={subtitle ?? (count !== undefined ? `${count.toLocaleString()} ${count === 1 ? 'photo' : 'photos'} from staging` : undefined)}
      icon='photo-plus'
      pattern='album'
      size='lg'
      onSubmit={() => setup && onConfirm(setup)}
    >
      <DetailsAndAccess access={<NewAccessFields access={draft.access} />}>
        <NewAlbumFields draft={draft} nameHint={hint} />
      </DetailsAndAccess>
      <DialogActions>
        <Button variant='default' onClick={onClose}>Cancel</Button>
        <Button type='submit' disabled={!setup}>Create album</Button>
      </DialogActions>
    </Dialog>
  );
}
