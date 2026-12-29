import { Badge } from '@mantine/core';
import { useInViewport } from '@mantine/hooks';
import { useAlbumCover, useNodeNames } from '@ein/ui/hooks';
import { EntityCard, picturesIn, TablerIcon } from '@ein/ui/components';
import { CardTextParts, countOf, formatRange, plainMarkdown } from '@ein/ui/lib';
import type { AlbumListItem } from '@archive/media/api';
import { isSuggestedAlbum } from '../lib/album-origin.ts';

type AlbumCardProps = {
  album: AlbumListItem;
  /** The route the card opens. */
  href: string;
};

/**
 * An unrenamed suggested album is *named* after its dates — alone, or after the
 * location — so the range line would only repeat the title. It earns its location once
 * the album has a name.
 */
function datesRepeatTitle(album: AlbumListItem): boolean {
  return isSuggestedAlbum(album.origin) && album.title.endsWith(formatRange(album.timeStart, album.timeEnd));
}

/** What an album's card draws below its title, for `CardGrid`'s `textParts`. */
export function albumCardText(album: AlbumListItem): CardTextParts {
  return { date: true, badges: isSuggestedAlbum(album.origin) };
}

/**
 * An album's card, for one someone made and for one EiN suggested: its cover, which the pointer
 * flips through the pictures in the album from, its name, its dates and how many it holds.
 *
 * All of it comes from the album's row in a listing. Only an album that names no cover is looked
 * into for its first picture, once the card is scrolled into view.
 *
 * A suggested album says so: the same card in the same grid, with an icon where a cover is
 * missing and a badge that names what it is, because "who made this" changes what the album
 * means and whether its grouping is worth trusting. A trip says how many days it covers, which
 * is the one number that tells a week away from an afternoon.
 */
export function AlbumCard({ album, href }: AlbumCardProps) {
  const { ref, inViewport } = useInViewport();
  const first = useAlbumCover(album, inViewport && !album.cover);

  const suggested = isSuggestedAlbum(album.origin);
  const trip = suggested && album.kind === 'trip';
  const { locationPath } = album;
  const locationName = useNodeNames(suggested && locationPath ? [locationPath] : []).get(locationPath ?? '');

  const dated = Boolean(album.timeStart) && !datesRepeatTitle(album);
  const count = album.itemCount || album.memberCount;

  return (
    <EntityCard
      ref={ref}
      title={album.title}
      href={href}
      kind={suggested ? 'suggested' : 'album'}
      cover={album.cover}
      coverUrl={album.cover ? undefined : first.coverUrl}
      coverFallbackUrl={first.coverFallbackUrl}
      flip={() => picturesIn('--under', album.path)}
      icon={suggested ? <TablerIcon name={trip ? 'route' : 'calendar-event'} size={40} stroke={1} /> : undefined}
      count={dated ? count : undefined}
      timeStart={dated ? album.timeStart : undefined}
      timeEnd={dated ? album.timeEnd : undefined}
      description={!dated && count ? countOf(count, 'item', 'items') : undefined}
      hoverText={album.description ? `${album.title}\n\n${plainMarkdown(album.description)}` : album.title}
      badges={suggested && (
        <>
          <Badge size='xs' variant='light' color='violet' leftSection={<TablerIcon name='sparkles' size={10} />}>
            Suggested
          </Badge>
          {trip && (
            <Badge size='xs' variant='light' color='blue' leftSection={<TablerIcon name='route' size={10} />}>
              Trip · {album.days} days
            </Badge>
          )}
          {locationName && (
            <Badge size='xs' variant='light' color='teal' leftSection={<TablerIcon name='map-pin' size={10} />}>
              {locationName}
            </Badge>
          )}
          {album.pinned && <Badge size='xs' variant='light' color='grape' leftSection={<TablerIcon name='pin' size={10} />}>Yours</Badge>}
          {album.provisional && !album.pinned && <Badge size='xs' variant='light' color='yellow' leftSection={<TablerIcon name='hourglass' size={10} />}>Indexing</Badge>}
        </>
      )}
    />
  );
}
