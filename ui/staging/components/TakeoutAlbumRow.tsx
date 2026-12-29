import { formatRange, TablerIcon } from '@ein/ui/components';
import { usePhone } from '@ein/ui/hooks';
import { Alert, Anchor, Box, Button, Checkbox, Group, Stack, Text } from '@mantine/core';
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { albumRoute } from '../../media/lib/album-path.ts';
import { hasPhotos, type TakeoutRow, whereabouts } from '../lib/takeout-rows.ts';
import type { GroupFailure } from './GroupHeader.tsx';
import { frameStyle } from './GroupSection.tsx';
import { Samples } from './Samples.tsx';

/** How many of its pictures a row shows, and how large, on a phone and wider. */
const SAMPLES = { phone: { count: 5, size: 56 }, desktop: { count: 5, size: 52 } };

type Props = {
  row: TakeoutRow;
  selected: boolean;
  onSelect: () => void;
  onCreate: () => void;
  onAdd: () => void;
  onIgnore: () => void;
  /** The last decision on it failed. */
  failure?: GroupFailure;
};

/** What a row says of its album: its name, its days, where its photos are, and which library album has most of them. */
function Facts({ row }: { row: TakeoutRow }) {
  return (
    <Box style={{ minWidth: 0, flex: 1 }}>
      <Text fw={600} truncate title={[row.title, row.description].filter(Boolean).join('\n')}>{row.title}</Text>
      <Text size='xs' c='dimmed'>{[formatRange(row.days?.from, row.days?.to), whereabouts(row)].filter(Boolean).join(' · ')}</Text>
      {row.in && (
        <Text size='xs' c='dimmed' truncate>
          {row.in.holds.toLocaleString()} of them in <Anchor component={Link} to={albumRoute(row.in.path)} inherit>{row.in.title}</Anchor>
        </Text>
      )}
    </Box>
  );
}

/** One album of a Google Photos export on the Google albums tab: some of its pictures, what is known of it, and what to do with it. */
export function TakeoutAlbumRow({ row, selected, onSelect, onCreate, onAdd, onIgnore, failure }: Props) {
  const phone = usePhone();
  const { count, size } = phone ? SAMPLES.phone : SAMPLES.desktop;
  const there = hasPhotos(row);
  const pictures = <Samples paths={row.sample} count={count} size={size} />;
  const checkbox: ReactNode = <Checkbox size='xs' checked={selected} onChange={onSelect} aria-label={`Select ${row.title}`} styles={{ input: { cursor: 'pointer' } }} />;
  const actions = (
    <Group gap={6} wrap='nowrap' style={{ flexShrink: 0 }}>
      <Button size='compact-sm' variant='light' leftSection={<TablerIcon name='photo-plus' size={14} />} disabled={!there} onClick={onCreate}>Create album</Button>
      <Button size='compact-sm' variant='default' disabled={!there} onClick={onAdd}>Add to existing…</Button>
      <Button size='compact-sm' variant='subtle' color='gray' onClick={onIgnore}>Ignore</Button>
    </Group>
  );

  return (
    <Box p='sm' style={frameStyle(false, selected)} data-takeout-album={row.path}>
      {phone
        ? (
          <Stack gap='xs'>
            <Group gap='sm' wrap='nowrap'>
              {checkbox}
              <Facts row={row} />
            </Group>
            {pictures}
            {actions}
          </Stack>
        )
        : (
          <Group gap='md' wrap='nowrap'>
            {checkbox}
            {pictures}
            <Facts row={row} />
            {actions}
          </Group>
        )}
      {failure && (
        <Alert color='red' variant='light' mt='sm' py={6}>
          <Group justify='space-between' wrap='nowrap' gap='sm'>
            <Text size='sm'>{failure.message}</Text>
            <Button size='compact-xs' variant='light' color='red' onClick={failure.retry} style={{ flexShrink: 0 }}>Retry</Button>
          </Group>
        </Alert>
      )}
    </Box>
  );
}
