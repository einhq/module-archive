import type { StagingAlbumRef } from '@archive/staging/api';
import { formatRange, MediaGrid, TablerIcon } from '@ein/ui/components';
import { useAccessIds, useEntityComplete } from '@ein/ui/hooks';
import { canWrite, countOf } from '@ein/ui/lib';
import { ActionIcon, Alert, Box, Button, CloseButton, Group, List, Loader, Paper, Stack, Text, TextInput, Tooltip } from '@mantine/core';
import { type ReactNode, useEffect, useState } from 'react';
import { albumRoute } from '../../media/lib/album-path.ts';
import { useAlbumSample } from '../hooks/useAlbumSample.ts';
import type { AlbumTarget } from '../lib/destinations.ts';

/** Pictures shown of each album, in one low row. */
const PICTURES = 12;
const ROW = 96;
/** Albums found by name that are shown at once. */
const FOUND_SHOWN = 5;

/**
 * One album the dialog offers: its name, with a link that opens it in another tab, and what is
 * known of it; why it is suggested, a point each; a row of its pictures nearest the group's days;
 * and the button that files there.
 */
export function AlbumOffer(
  { album, timeStart, timeEnd, detail, p, reasons, writable, action = 'Move here', onMove, onReject }: {
    album: AlbumTarget;
    /** When the group was taken, which the pictures shown are nearest to. */
    timeStart?: string;
    timeEnd?: string;
    detail?: string;
    /** How likely it is where the group goes, for a suggestion. */
    p?: number;
    reasons?: readonly string[];
    writable: boolean;
    /** What its button says. */
    action?: string;
    onMove: () => void;
    onReject?: () => void;
  },
) {
  const { items, loaded, error } = useAlbumSample(album.path, timeStart, timeEnd, PICTURES);
  return (
    <Paper withBorder radius='md' p='md'>
      <Group justify='space-between' wrap='nowrap' gap='md' align='flex-start' mb='sm'>
        <Box style={{ minWidth: 0, flex: 1 }}>
          <Group gap={6} wrap='nowrap'>
            <Text fw={600} truncate title={album.path} c={writable ? undefined : 'dimmed'} style={{ minWidth: 0 }}>{album.title}</Text>
            <Tooltip label='Open the album in a new tab'>
              <ActionIcon
                component='a'
                href={albumRoute(album.path)}
                target='_blank'
                rel='noopener'
                size='sm'
                variant='subtle'
                color='gray'
                aria-label={`Open ${album.title} in a new tab`}
              >
                <TablerIcon name='external-link' size={14} />
              </ActionIcon>
            </Tooltip>
            {p !== undefined && <Text size='sm' c='dimmed' style={{ flexShrink: 0 }}>{Math.round(p * 100)}%</Text>}
          </Group>
          {detail && <Text size='sm' c='dimmed' truncate mt={2}>{detail}</Text>}
        </Box>
        <Group gap={4} wrap='nowrap'>
          {onReject && <Button size='compact-sm' variant='subtle' color='gray' onClick={onReject}>Not this album</Button>}
          <Button size='compact-sm' variant='light' leftSection={<TablerIcon name='photo-check' size={14} />} disabled={!writable} onClick={onMove}>
            {action}
          </Button>
        </Group>
      </Group>
      {reasons && reasons.length > 0 && (
        <List size='sm' spacing={6} mb='md' icon={<TablerIcon name='point-filled' size={12} color='var(--mrx-accent)' />} center>
          {reasons.map((reason) => <List.Item key={reason}>{reason}</List.Item>)}
        </List>
      )}
      {error
        ? <Alert color='red' variant='light' py={4}>{error}</Alert>
        : !loaded
        ? <MediaGrid items={[]} loading targetRowHeight={ROW} />
        : items.length === 0
        ? <Text size='xs' c='dimmed'>No pictures here.</Text>
        : (
          <Box style={{ maxHeight: ROW, overflow: 'hidden' }}>
            <MediaGrid items={items} targetRowHeight={ROW} tileKeys={false} />
          </Box>
        )}
    </Paper>
  );
}

/** What is known of an album offered: its days, how many photos it has, and whether the reader can only look at it. */
export const albumFacts = ({ timeStart, timeEnd, count, writable }: StagingAlbumRef): string =>
  [formatRange(timeStart, timeEnd), count === undefined ? '' : countOf(count, 'photo', 'photos'), writable ? '' : 'view only'].filter(Boolean).join(' · ');

type FinderProps = {
  /** The dialog it is in is open; it starts empty each time. */
  opened: boolean;
  /** Albums that are suggested below it already, by path. */
  suggested: ReadonlySet<string>;
  timeStart?: string;
  timeEnd?: string;
  action?: string;
  onMove: (album: AlbumTarget) => void;
  /** What is shown while nothing is searched for: the suggestions. */
  children: ReactNode;
};

/** A search by name for any album the reader may file into, each found one an `AlbumOffer`; the suggestions while it is empty. */
export function AlbumFinder({ opened, suggested, timeStart, timeEnd, action, onMove, children }: FinderProps) {
  const access = useAccessIds();
  const [query, setQuery] = useState('');
  useEffect(() => {
    if (opened) setQuery('');
  }, [opened]);
  const words = query.trim();
  const { hits, loading } = useEntityComplete(opened && words ? words : undefined, ['album']);
  const found = hits.filter((hit) => !suggested.has(hit.path) && canWrite(hit.ownership, access)).slice(0, FOUND_SHOWN);

  return (
    <Stack gap='sm'>
      <TextInput
        data-autofocus
        placeholder='Find another album'
        value={query}
        onChange={(event) => setQuery(event.currentTarget.value)}
        leftSection={<TablerIcon name='search' size={16} />}
        rightSection={loading ? <Loader size={14} /> : query ? <CloseButton size='sm' aria-label='Clear the search' onClick={() => setQuery('')} /> : undefined}
      />
      <Stack gap='md' mih={200}>
        {!words
          ? children
          : !loading && found.length === 0
          ? <Text size='sm' c='dimmed' px='xs'>No other album you can add to is called that.</Text>
          : found.map((hit) => (
            <AlbumOffer
              key={hit.path}
              album={{ path: hit.path, title: hit.name }}
              timeStart={timeStart}
              timeEnd={timeEnd}
              writable
              action={action}
              onMove={() => onMove({ path: hit.path, title: hit.name })}
            />
          ))}
      </Stack>
    </Stack>
  );
}
