import { AlbumCard, albumCardText } from '../components/AlbumCard.tsx';
import {
  BrowsePage,
  type BrowseView,
  CardGrid,
  EmptyState,
  HeaderChoice,
  HeaderChoices,
  HeaderStats,
  ListFilterInput,
  NameList,
  PageLoader,
  Shelf,
  TablerIcon,
} from '@ein/ui/components';
import { mayWrite, openDialog } from '@ein/ui/signals';
import { Button, Text } from '@mantine/core';
import { useHeaderHeight, usePersistedState, useUrlParam } from '@ein/ui/hooks';
import { useAlbums } from '../hooks/useAlbums.ts';
import { compareNames, countOf, formatWhen, initialOf, matchesText, paramsFromFilters } from '@ein/ui/lib';
import type { AlbumListItem } from '@archive/media/api';
import { byDate, dateKeyOf, facetsFromItems, indexAtDate, sectionsForItems } from '../lib/album-facets.ts';
import { albumShelves } from '../lib/album-shelves.ts';
import { useCallback, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { TimelineScrubber } from '../../components/TimelineScrubber.tsx';
import { buildScrubberModel, offsetAtPosition, scrollAnchorsForSections, scrollAnchorsWithBounds, type ScrubberSelection } from '../../lib/timeline-scrubber.ts';
import { albumRoute } from '../lib/album-path.ts';

type AlbumSort = 'newest' | 'oldest' | 'name' | 'size';

const compareBy: Record<AlbumSort, (a: AlbumListItem, b: AlbumListItem) => number> = {
  newest: byDate('newest'),
  oldest: byDate('oldest'),
  name: (a, b) => compareNames(a.title, b.title),
  size: (a, b) => (b.itemCount ?? 0) - (a.itemCount ?? 0),
};

const keyOf = (album: AlbumListItem) => album.path;
const card = (album: AlbumListItem) => <AlbumCard album={album} href={albumRoute(album.path)} />;

/** What the list is grouped by in each order. */
const yearOf = (album: AlbumListItem) => dateKeyOf(album)?.slice(0, 4) ?? 'No date';
const groupBy: Record<AlbumSort, ((album: AlbumListItem) => string) | undefined> = {
  newest: yearOf,
  oldest: yearOf,
  name: (album) => initialOf(album.title),
  size: undefined,
};

export const handle = { fullBleed: true };

export default function AlbumsPage() {
  const [search, setSearch] = useUrlParam('q');
  // Persisted: these belong to the reader, not to one visit.
  const [sortBy, setSortBy] = usePersistedState<AlbumSort>('albums.list.sort', 'newest');
  const { albums, loading, error } = useAlbums();
  const navigate = useNavigate();

  const shown = useMemo(
    // Matching on the title, not the slug: "Sommar i Exempelstad" is what is on the card.
    () => albums.filter((album) => matchesText([album.title], search)).toSorted(compareBy[sortBy]),
    [albums, search, sortBy],
  );
  const dated = sortBy === 'newest' || sortBy === 'oldest';

  const body = (view: BrowseView) => {
    if (error) return <Text c='red' ta='center' py='xl'>{error.message}</Text>;
    if (loading) return view === 'start' ? <Shelf title='Newest' items={undefined} itemKey={keyOf}>{card}</Shelf> : <PageLoader label='Loading albums…' />;
    if (albums.length === 0) {
      return (
        <EmptyState title='No albums yet' actions={mayWrite.value && <Button variant='light' onClick={() => openDialog('/albums/new')}>New album</Button>}>
          An album gathers the pictures of one occasion. Staging suggests albums for what you upload.
        </EmptyState>
      );
    }
    if (view === 'start') return <AlbumShelves albums={albums} />;
    if (shown.length === 0) return <Text c='dimmed' ta='center' py='xl'>No albums found matching "{search}"</Text>;
    if (view === 'cards') {
      return dated ? <DatedAlbums albums={shown} ascending={sortBy === 'oldest'} /> : <CardGrid items={shown} itemKey={keyOf} textParts={albumCardText}>{card}</CardGrid>;
    }
    return (
      <NameList
        items={shown}
        itemKey={keyOf}
        line={(album, grouped) => ({
          name: album.title,
          href: albumRoute(album.path),
          fact: formatWhen(album.timeStart, album.timeEnd, { year: !(grouped && dated) }),
          count: album.itemCount,
          cover: album.cover,
        })}
        group={groupBy[sortBy]}
        column={330}
      />
    );
  };

  return (
    <BrowsePage
      title='Albums'
      pattern='album'
      meta={<HeaderStats items={loading ? undefined : [countOf(albums.length, 'album', 'albums')]} />}
      actions={mayWrite.value ? { items: [{ label: 'Highlights', icon: 'sparkles', button: true, onClick: () => navigate('/highlights') }] } : undefined}
      narrowed={Boolean(search)}
      startOnly={!loading && albums.length === 0}
      input={<ListFilterInput value={search} onChange={setSearch} what='albums' />}
      choices={
        <HeaderChoices>
          <HeaderChoice
            label='Sort'
            value={sortBy}
            onChange={(value) => setSortBy(value as AlbumSort)}
            options={[
              { value: 'newest', label: 'Newest first', icon: <TablerIcon name='sort-descending' size={18} /> },
              { value: 'oldest', label: 'Oldest first', icon: <TablerIcon name='sort-ascending' size={18} /> },
              { value: 'name', label: 'Name (A-Z)', icon: <TablerIcon name='sort-ascending-letters' size={18} /> },
              { value: 'size', label: 'Most items', icon: <TablerIcon name='sort-descending-numbers' size={18} /> },
            ]}
          />
        </HeaderChoices>
      }
    >
      {body}
    </BrowsePage>
  );
}

function AlbumShelves({ albums }: { albums: readonly AlbumListItem[] }) {
  const shelves = useMemo(() => albumShelves(albums, new Date()), [albums]);
  return shelves.map(({ title, albums, label, total }) => (
    <Shelf
      key={label ? `label:${label}` : title}
      title={title}
      total={total}
      href={label && `/search?${paramsFromFilters({ kinds: ['album'], tags: [label] }, { tab: 'cards' })}`}
      items={albums}
      itemKey={keyOf}
    >
      {card}
    </Shelf>
  ));
}

/** What is left between the header and the row the time rail brings up. */
const UNDER_HEADER = 12;

/** Albums in date order, with the time rail beside them. */
function DatedAlbums({ albums, ascending }: { albums: readonly AlbumListItem[]; ascending: boolean }) {
  // Every album is already loaded, so the facets are counted rather than fetched
  // and a seek is a scroll rather than a refetch.
  const facets = useMemo(() => facetsFromItems(albums), [albums]);
  const model = useMemo(() => buildScrubberModel(facets, ascending), [facets, ascending]);

  const [geometry, setGeometry] = useState<{ columns: number; cardHeight: number; gap: number; height: number }>();
  const gridTopRef = useRef<HTMLDivElement | null>(null);
  /** The same node as state, so the rail can start under the page's own header. */
  const [gridTopNode, setGridTopNode] = useState<HTMLDivElement | null>(null);
  const setGridTop = useCallback((node: HTMLDivElement | null) => {
    gridTopRef.current = node;
    setGridTopNode(node);
  }, []);

  const headerHeight = useHeaderHeight();
  /** Scrolls an offset in the grid's own coordinates up to right under the header. */
  const scrollToOffset = useCallback((offset: number) => {
    const top = gridTopRef.current?.getBoundingClientRect().top;
    if (top === undefined) return;
    globalThis.scrollTo({ top: globalThis.scrollY + top + offset - headerHeight - UNDER_HEADER, behavior: 'instant' });
  }, [headerHeight]);

  const anchors = useMemo(() => {
    if (!geometry) return [];
    const sections = sectionsForItems(albums, model.mode === 'year' ? 7 : 10, geometry);
    return scrollAnchorsWithBounds(scrollAnchorsForSections(model, sections), model.targets.length, 0, geometry.height);
  }, [model, geometry, albums]);

  // Both the drag and the release scroll loaded geometry — there is nothing to
  // seek to, since the page is holding the whole list already.
  const scrub = useCallback((selection: ScrubberSelection) => {
    const offset = offsetAtPosition(anchors, selection.position);
    if (offset === undefined) return false;
    scrollToOffset(offset);
    return true;
  }, [anchors, scrollToOffset]);

  const seek = useCallback((date: string) => {
    const index = indexAtDate(albums, date, ascending);
    if (index < 0 || !geometry) return;
    scrollToOffset(Math.floor(index / geometry.columns) * (geometry.cardHeight + geometry.gap));
  }, [albums, geometry, scrollToOffset, ascending]);

  return (
    <div ref={setGridTop}>
      <CardGrid items={albums} itemKey={keyOf} textParts={albumCardText} onGeometry={setGeometry}>{card}</CardGrid>
      <TimelineScrubber facets={facets} onSeek={seek} onScrub={scrub} below={gridTopNode} ascending={ascending} />
    </div>
  );
}
