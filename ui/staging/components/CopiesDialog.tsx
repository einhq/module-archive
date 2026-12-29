import type { DuplicateMember, DuplicateSet } from '@archive/media/api';
import { Dialog, DialogActions, TablerIcon } from '@ein/ui/components';
import { gridUrl, parentPath } from '@ein/ui/lib';
import { Anchor, Box, Button, Group, Text } from '@mantine/core';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { albumRoute } from '../../media/lib/album-path.ts';
import { countWord, droppedPaths, inWords } from '../lib/duplicate-sets.ts';
import type { CategoryPlace } from '../lib/folders.ts';
import { Picture } from './DecisionRow.tsx';
import './duplicates.css';
import { FolderPath } from './FolderPath.tsx';
import { Places, PlaceText } from './Places.tsx';

type Props = {
  /** The category whose copies can be removed. */
  category: CategoryPlace;
  /** The file, by its set of exact copies; null keeps the dialog closed. */
  set: DuplicateSet | null;
  onClose: () => void;
  /** Keep `keep`, by id, and remove the category's other copies of it (`staging dedupe <key> --keep`). */
  onResolve: (set: DuplicateSet, keep: string) => void;
};

/**
 * Where one file lies more than once, and which of its copies to keep: they are the same bytes, so
 * it shows the picture once, and each place it lies in with what becomes of it there. The library's
 * is always the one kept.
 */
export function CopiesDialog({ category, set, onClose, onResolve }: Props) {
  const [keep, setKeep] = useState(set?.keep ?? '');
  useEffect(() => setKeep(set?.keep ?? ''), [set?.key]);
  if (!set) return null;

  const members = [...set.existing, ...set.staged];
  const gone = new Set(droppedPaths(set, keep, category.path));
  const inLibrary = set.existing.length > 0;
  const drawn = members.find((member) => member.thumbnails) ?? members[0];
  const named = new Set(members.map((member) => member.name)).size > 1;
  const where = (member: DuplicateMember) => {
    if (member.place === 'inbox') return <FolderPath category={category} path={parentPath(member.path)} copies />;
    if (!member.album) return 'The library, in no album';
    return (
      <>
        <Anchor component={Link} to={albumRoute(member.album.path)} inherit fw={600} c='bright' underline='hover'>{member.album.name}</Anchor>, in the library
      </>
    );
  };
  const fateOf = (member: DuplicateMember) =>
    gone.has(member.path) ? 'To the trash' : member.id === keep ? 'Kept here' : member.place === 'library' ? 'Stays in the library' : 'Stays, in another category';
  const places = members.map((member) => ({ id: member.id, where: where(member), named: named ? member.name : undefined, fate: fateOf(member) }));

  return (
    <Dialog
      opened
      onClose={onClose}
      title={`The same file in ${inWords(members.length)} places`}
      subtitle='Byte for byte alike, so only where it is kept makes a difference.'
      icon='copy'
      pattern='staging'
      size='lg'
      onSubmit={() => onResolve(set, keep)}
    >
      <Group align='flex-start' gap='lg'>
        <Box className='mrx-copies-picture'>
          <Picture src={gridUrl(drawn.previewPath, drawn.thumbnails)} alt={drawn.name} />
        </Box>
        <Box style={{ flex: '1 1 300px', minWidth: 0 }}>
          {inLibrary
            ? places.map(({ id, ...place }) => (
              <Text key={id} size='sm' component='div' className='mrx-place mrx-place-fixed' data-chosen={id === keep || undefined}>
                <PlaceText {...place} />
              </Text>
            ))
            : <Places label='Keep it in' chosen={keep} onChoose={setKeep} places={places} />}
        </Box>
      </Group>
      <DialogActions>
        <Button variant='default' onClick={onClose}>Cancel</Button>
        <Button type='submit' disabled={gone.size === 0} leftSection={<TablerIcon name='trash' size={14} />}>
          Remove {countWord('exact', gone.size)}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
