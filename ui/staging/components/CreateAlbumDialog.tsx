import { DetailsAndAccess, Dialog, DialogActions, NewAccessFields } from '@ein/ui/components';
import { Button } from '@mantine/core';
import { NewAlbumFields } from '../../media/components/NewAlbumFields.tsx';
import { type AlbumSetup, type AlbumStart, useAlbumDraft } from '../../media/hooks/useAlbumDraft.ts';

type Props = {
  /** What the album starts from, and how many pictures it gets; null keeps the dialog closed. The same object while it is open. */
  group: AlbumStart & { count?: number } | null;
  onClose: () => void;
  onConfirm: (setup: AlbumSetup) => void;
};

/**
 * Create album (N) on a group, or on the pictures selected in it: everything about the library
 * album it becomes, starting from the suggested name and the pictures' days. The album's path is
 * made from the name confirmed here.
 */
export function CreateAlbumDialog({ group, onClose, onConfirm }: Props) {
  const draft = useAlbumDraft(group);
  const { setup } = draft;
  const count = group?.count;

  return (
    <Dialog
      opened={group !== null}
      onClose={onClose}
      title='Create album'
      subtitle={count !== undefined ? `${count.toLocaleString()} ${count === 1 ? 'photo' : 'photos'} from staging` : undefined}
      icon='photo-plus'
      pattern='album'
      size='lg'
      onSubmit={() => setup && onConfirm(setup)}
    >
      <DetailsAndAccess access={<NewAccessFields access={draft.access} />}>
        <NewAlbumFields draft={draft} nameHint='The photos leave staging for the new album.' />
      </DetailsAndAccess>
      <DialogActions>
        <Button variant='default' onClick={onClose}>Cancel</Button>
        <Button type='submit' disabled={!setup}>Create album</Button>
      </DialogActions>
    </Dialog>
  );
}
