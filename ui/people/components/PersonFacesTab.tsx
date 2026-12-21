import { SetCoverAction } from '../../media/components/SetCoverAction.tsx';
import { MediaGrid, MediaSelectionBar, MoreLoader, TablerIcon } from '@ein/ui/components';
import { TimelineScrubber } from '../../components/TimelineScrubber.tsx';
import { buildScrubberModel } from '../../lib/timeline-scrubber.ts';
import { groupByMonth } from '../lib/face-groups.ts';
import { Alert, Box, Group, SegmentedControl, Stack, Text } from '@mantine/core';
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { type PersonFace, usePersonFaces } from '../hooks/usePersonFaces.ts';
import { forgetCover, holdElement, useHeaderHeight, useLoadMoreSentinel, useMediaSelection, usePrependHold } from '@ein/ui/hooks';
import type { PersonEntry } from '../hooks/usePeople.ts';
import { forgetSubjectFacets } from '../../hooks/useSubjectFacets.ts';
import { FACE_CROP_NAME } from '../lib/face-crop.ts';
import { mediaItemFrom, shq, TO_TOP_EVENT } from '@ein/ui/lib';
import { execCommand, type MediaItem, openMediaAt } from '@ein/ui/signals';
import { NotThisPersonAction } from './NotThisPersonAction.tsx';
import type { FaceDoubtView } from '@archive/people/api';
import { ConfirmFacesAction } from './ConfirmFacesAction.tsx';

/** Faces are small pictures; at the photo grid's row height a crop is upscaled past its pixels. */
const FACE_ROW_HEIGHT = 140;

/** Below this a time rail has nothing to do, as on the media tab. */
const RAIL_MIN_FACES = 120;

type Props = {
  person: { path: string; name: string };
  /** Named people, for moving a face to the person it really is. */
  named: PersonEntry[];
};

/** `IMG_4021-face-0.avif`: a crop saved to disk should still say which photo it came from. */
const cropName = (face: PersonFace): string => {
  const [photo, , faceName] = face.facePath.split('/').slice(-3);
  return `${photo.replace(/\.[^.]+$/, '')}-${faceName}.avif`;
};

/** Under a doubtful face: who asked, or who it looks like. */
const doubtBadge = (doubt: FaceDoubtView): ReactNode => (
  <Text className='mrx-tile-badge' component='span' size='xs' fw={600} px={7} py={2} truncate>
    {'markedBy' in doubt ? `asked by ${doubt.markedBy}` : `like ${doubt.likeName}`}
  </Text>
);

/**
 * Every face assigned to a person, as a grid of their crops, newest first under a header per
 * month, with the media tab's time rail beside it.
 *
 * The tiles are the crops — the one picture known to show this person and nobody else — so a
 * selection downloads crops and "Set as cover" links one. Opening a tile shows the photo the
 * face was cut from instead, since that is what a click on a face is asking for; the lightbox
 * steps through the photos in the same order as the grid. "Not <name>" takes wrong faces off.
 *
 * The faces arrive a page at a time as the grid scrolls, and the rail starts the list at any
 * date without loading what lies before it. Selection, select-all and the lightbox cover the
 * loaded ones, so the count above the grid says when that is not all.
 *
 * When faces of this person are in question — somebody marked them doubtful, or an audit found
 * them looking more like somebody else — a switch (`?faces=doubtful`) lists only those, the ones
 * somebody asked about first, each labelled with who asked or who it looks like. The reviewer
 * takes the wrong ones off with "Not <name>", which offers the look-alike, and keeps the rest
 * with "Is <name>".
 */
export function PersonFacesTab({ person, named }: Props) {
  const [searchParams, setSearchParams] = useSearchParams();
  const onlyDoubtful = searchParams.get('faces') === 'doubtful';
  const showDoubtful = (on: boolean) =>
    setSearchParams((params) => {
      if (on) params.set('faces', 'doubtful');
      else params.delete('faces');
      return params;
    }, { replace: true });
  // The page prepended above a sought date must not move what is being looked at.
  const landingRef = useRef<(() => void) | null>(null);
  const [prependedAt, setPrependedAt] = useState(0);
  const prependHold = usePrependHold(prependedAt, null);
  const beforePrepend = useCallback(() => {
    // Two holds would each make up for the new rows, moving the list twice.
    landingRef.current?.();
    prependHold.capture();
    setPrependedAt((count) => count + 1);
  }, [prependHold]);
  const {
    faces,
    total,
    doubtful,
    dates,
    loading,
    loadingMore,
    hasMore,
    loadMore,
    loadingNewer,
    hasNewer,
    loadNewer,
    seek,
    soughtDate,
    seams,
    error,
    refetch,
    removeFaces,
  } = usePersonFaces(person.path, { doubtful: onlyDoubtful, beforePrepend });
  const sentinelRef = useLoadMoreSentinel(hasMore && !error, loading || loadingMore, loadMore);
  const topSentinelRef = useLoadMoreSentinel(hasNewer && !error, loading || loadingNewer, loadNewer);

  // Doubtful faces are in order of doubt, not of time: one grid, and no rail.
  const groups = useMemo(() => onlyDoubtful ? [{ key: '', label: '', faces, start: 0, continued: true }] : groupByMonth(faces, seams), [faces, seams, onlyDoubtful]);
  const railModel = useMemo(() => dates && buildScrubberModel(dates), [dates]);
  const showRail = !onlyDoubtful && total > RAIL_MIN_FACES && (railModel?.targets.length ?? 0) >= 2;

  const headerHeight = useHeaderHeight();
  const [listNode, setListNode] = useState<HTMLDivElement | null>(null);
  const headersRef = useRef(new Map<string, HTMLElement>());
  const [topMonth, setTopMonth] = useState<string | undefined>(undefined);
  useEffect(() => {
    if (!showRail) return;
    const observer = new IntersectionObserver((entries) => {
      const visible = entries.filter((entry) => entry.isIntersecting)
        .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
      const key = visible?.target.getAttribute('data-month');
      if (key) setTopMonth(key);
    }, { rootMargin: `-${headerHeight}px 0px -85% 0px` });
    for (const node of headersRef.current.values()) observer.observe(node);
    return () => observer.disconnect();
  }, [groups, showRail, headerHeight]);

  const onSeek = useCallback((date: string) => {
    setTopMonth(date);
    // A month already drawn is scrolled to; any other is what the list starts at instead, from
    // its first face, so the page above never takes over its header.
    const month = date.slice(0, 7);
    const header = headersRef.current.get(month);
    if (header) header.scrollIntoView({ block: 'start', behavior: 'instant' });
    else seek(month);
  }, [seek]);

  // Landing after a seek, held while the grid takes its real height.
  useLayoutEffect(() => {
    if (soughtDate === null) return;
    const first = listNode?.querySelector('[data-date-divider]');
    if (!first) return;
    first.scrollIntoView({ block: 'start', behavior: 'instant' });
    landingRef.current?.();
    landingRef.current = holdElement(first, null);
  }, [soughtDate, listNode]);
  useEffect(() => () => landingRef.current?.(), []);

  // Back to the top lets go of the sought date, or the top would be that date.
  useEffect(() => {
    const toTop = () => {
      landingRef.current?.();
      seek(null);
      setTopMonth(undefined);
    };
    globalThis.addEventListener(TO_TOP_EVENT, toTop);
    return () => globalThis.removeEventListener(TO_TOP_EVENT, toTop);
  }, [seek]);

  /**
   * Faces left this person. If one of them was the cover, the cover now shows somebody else,
   * so `person-cover` is asked straight away rather than at the next sweep.
   */
  const afterDetach = (facePaths: string[]) => {
    if (facePaths.length > 0) removeFaces(facePaths);
    else refetch();
    // A face that left may have taken its photo out of this person's media.
    forgetSubjectFacets();
    execCommand(`person-cover ${shq(person.path)}`).then(() => forgetCover(person.path)).catch(() => {});
  };

  const crops = useMemo<MediaItem[]>(
    () =>
      faces.map((face) =>
        mediaItemFrom({
          path: `${face.facePath}/${FACE_CROP_NAME}`,
          ...(face.cropVersion ? { version: face.cropVersion } : {}),
          name: cropName(face),
          mimetype: 'image/avif',
          hasDerivatives: false,
          // A crop has no rotation of its own: it is cut from the display frame.
          width: face.cropWidth,
          height: face.cropHeight,
          takenAt: face.takenAt,
        })
      ),
    [faces],
  );

  const photos = useMemo<MediaItem[]>(
    () =>
      faces.map((face, index) =>
        face.filePath
          ? mediaItemFrom({
            path: face.filePath,
            mimetype: face.mimetype,
            width: face.width,
            height: face.height,
            angle: face.angle,
            takenAt: face.takenAt,
          })
          : crops[index]
      ),
    [faces, crops],
  );

  const selection = useMediaSelection(crops);
  const tags = useMemo(() => new Set(faces.filter((face) => !face.hasFace).map((face) => face.facePath)), [faces]);
  const doubtOf = useMemo(() => new Map(faces.filter((face) => face.doubt).map((face) => [`${face.facePath}/${FACE_CROP_NAME}`, face.doubt!])), [faces]);
  // The person the whole selection looks like, if it is one person.
  const suggested = useMemo(() => {
    const likes = new Set([...selection.selected].map((path) => {
      const doubt = doubtOf.get(path);
      return doubt && 'likePath' in doubt ? doubt.likePath : undefined;
    }));
    const [only] = likes;
    return likes.size === 1 ? only : undefined;
  }, [selection.selected, doubtOf]);

  if (error) {
    return <Alert color='red' icon={<TablerIcon name='alert-circle' size={16} />} variant='light'>{error.message}</Alert>;
  }
  const listSwitch = (doubtful > 0 || onlyDoubtful) && (
    <SegmentedControl
      size='xs'
      value={onlyDoubtful ? 'doubtful' : 'all'}
      onChange={(value) => showDoubtful(value === 'doubtful')}
      data={[{ value: 'all', label: 'All faces' }, { value: 'doubtful', label: `Doubtful (${doubtful.toLocaleString()})` }]}
    />
  );
  if (!loading && total === 0) {
    return (
      <>
        {listSwitch && <Group mb='xs'>{listSwitch}</Group>}
        <Text c='dimmed'>
          {onlyDoubtful ? `No doubtful faces of ${person.name} left.` : `No faces of ${person.name} yet. They appear here once a detected face is assigned to them.`}
        </Text>
      </>
    );
  }

  return (
    <>
      {(listSwitch || hasMore || hasNewer) && (
        <Group mb='xs' gap='sm'>
          {listSwitch}
          {onlyDoubtful && (
            <Text size='sm' c='dimmed'>
              Faces somebody is not sure of, or that look more like somebody else. Select the ones that are {person.name}, or take the rest off.
            </Text>
          )}
          {(hasMore || hasNewer) && (
            <Text size='sm' c='dimmed'>
              {faces.length.toLocaleString()} of {total.toLocaleString()} loaded
            </Text>
          )}
        </Group>
      )}
      {/* The list holds its own place when a page arrives above; the browser's anchoring would move it twice. */}
      <Stack ref={setListNode} gap='xs' style={{ overflowAnchor: 'none' }}>
        {hasNewer && !loading && <Box ref={topSentinelRef} h={1} />}
        {loading && <MediaGrid items={[]} targetRowHeight={FACE_ROW_HEIGHT} loading bleed />}
        {!loading && groups.map((group) => {
          const first = group.faces[0]?.facePath ?? group.key;
          return (
            <Box key={first} data-hold-anchor={first}>
              {!group.continued && (
                <Box
                  data-date-divider
                  data-month={group.key}
                  className='mrx-date-divider'
                  py='sm'
                  // A month scrolled to stops below the headers, not under them.
                  style={{ scrollMarginTop: headerHeight }}
                  ref={(node: HTMLDivElement | null) => {
                    if (node) headersRef.current.set(group.key, node);
                    else headersRef.current.delete(group.key);
                  }}
                >
                  <Box className='mrx-date-divider-label'>
                    <Text className='mrx-date-divider-text' fw={600} size='sm' component='span'>{group.label}</Text>
                  </Box>
                </Box>
              )}
              <MediaGrid
                items={crops.slice(group.start, group.start + group.faces.length)}
                indexOffset={group.start}
                lightboxItems={photos}
                onOpen={openMediaAt}
                selection={selection}
                targetRowHeight={FACE_ROW_HEIGHT}
                renderOverlay={doubtOf.size > 0 ? (item) => doubtOf.has(item.path) ? doubtBadge(doubtOf.get(item.path)!) : null : undefined}
                bleed
              />
            </Box>
          );
        })}
        {hasMore && !loading && !loadingMore && <Box ref={sentinelRef} h={1} />}
        {loadingMore && <MoreLoader />}
      </Stack>
      {showRail && <TimelineScrubber facets={dates} currentDate={topMonth} onSeek={onSeek} below={listNode} />}
      <MediaSelectionBar
        selection={selection}
        items={crops}
        onRemoved={() => {}}
        removable={false}
        archiveName={`${person.name} faces`}
        actions={
          <>
            <SetCoverAction selection={selection} items={crops} owner={person.path} />
            {onlyDoubtful && <ConfirmFacesAction selection={selection} items={crops} person={person} onApplied={() => refetch()} />}
            <NotThisPersonAction selection={selection} items={crops} tags={tags} person={person} named={named} suggested={suggested} onApplied={afterDetach} />
          </>
        }
      />
    </>
  );
}
