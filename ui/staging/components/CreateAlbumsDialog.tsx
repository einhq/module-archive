import { ALBUMS_ROOT } from '@archive/paths';
import { DetailsAndAccess, Dialog, DialogActions, NewAccessFields } from '@ein/ui/components';
import { type NewAccess, useNewAccess } from '@ein/ui/hooks';
import { Button, Group, ScrollArea, Stack, Text } from '@mantine/core';
import { albumWord, photoWord, type TakeoutRow } from '../lib/takeout-rows.ts';

type Props = {
  /** The albums to make; null keeps the dialog closed. */
  rows: TakeoutRow[] | null;
  onClose: () => void;
  /** Make them, each with the access chosen. */
  onConfirm: (rows: TakeoutRow[], access: NewAccess) => void;
};

/** Create N albums on the Google albums tab: which ones, by name, and who sees them, the same for all. */
export function CreateAlbumsDialog({ rows, onClose, onConfirm }: Props) {
  const access = useNewAccess('album', ALBUMS_ROOT, { enabled: rows !== null });
  const count = rows?.length ?? 0;
  return (
    <Dialog
      opened={rows !== null}
      onClose={onClose}
      title={`Create ${albumWord(count)}`}
      subtitle='Each is called as in Google Photos, and keeps its description.'
      icon='photo-plus'
      pattern='album'
      size='lg'
      onSubmit={() => rows && onConfirm(rows, access)}
    >
      <DetailsAndAccess access={<NewAccessFields access={access} />}>
        <ScrollArea.Autosize mah={360} type='auto'>
          <Stack gap={6}>
            {rows?.map((row) => (
              <Group key={row.path} justify='space-between' wrap='nowrap' gap='md' pr='sm'>
                <Text size='sm' truncate>{row.title}</Text>
                <Text size='sm' c='dimmed' style={{ flexShrink: 0 }}>{photoWord(row.staged + row.library)}</Text>
              </Group>
            ))}
          </Stack>
        </ScrollArea.Autosize>
      </DetailsAndAccess>
      <DialogActions>
        <Button variant='default' onClick={onClose}>Cancel</Button>
        <Button type='submit' disabled={access.loading}>Create {albumWord(count)}</Button>
      </DialogActions>
    </Dialog>
  );
}
