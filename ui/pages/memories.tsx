import { ActionIcon, Box, Button, Group, Loader, Text, Tooltip } from '@mantine/core';
import { useHotkeys } from '@mantine/hooks';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import type { DatedMedia, DayInHistory } from '@archive/media/api';
import { PageLoader, TablerIcon } from '@ein/ui/components';
import { useCommand, useShortcutHelp, useSurface, useWakeLock } from '@ein/ui/hooks';
import { mediaItemFrom, posterUrl } from '@ein/ui/lib';
import { type MediaItem, openMediaAt } from '@ein/ui/signals';
import '../components/memories.css';
import { aheadImage } from '../media/lib/ahead-image.ts';
import { yearsAgo } from '../components/MemoryRings.tsx';
import { StoryVideo } from '../components/StoryVideo.tsx';

export const handle = { fullBleed: true };

/** How long one picture stays. */
const SLIDE_SECONDS = 5;
/** The most of a video the story plays before it goes on. */
const VIDEO_SECONDS = 30;
/** Pictures a year can bring to the story. */
const PER_YEAR = 24;
/** Longer than the cross-fade (twice `--mrx-dur-slow`), after which the old picture goes. */
const FADE_MS = 800;
/** A press held this long pauses rather than steps. */
const HOLD_MS = 250;

/** What a picture is drawn from: the same for the one on screen and the ones fetched ahead of it. */
const slideSource = (item: MediaItem): { src: string; srcSet?: string } => ({
  src: item.type === 'photo' ? item.fullUrl : posterUrl(item.path, item.type, item.hasDerivatives),
  srcSet: item.srcSet || undefined,
});

/**
 * A picture or a video (`video` is its file, `src` its still) on screen, and whether it has loaded
 * (it fades in, and starts moving, once it has).
 */
type Layer = { key: string; src: string; srcSet?: string; video?: string; variant: 'a' | 'b'; loaded: boolean };

/** What the story says of a picture: its description, and the album it is in. */
function StoryCaption({ media }: { media: DatedMedia }) {
  if (!media.description && !media.album) return null;
  return (
    <Box className='mrx-story-caption'>
      {media.description && <Text c='white' lineClamp={3}>{media.description}</Text>}
      {media.album && (
        <Group gap={6} wrap='nowrap' c='gray.3'>
          <TablerIcon name='album' size={16} />
          <Text size='sm' truncate>{media.album.name}</Text>
        </Group>
      )}
    </Box>
  );
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/**
 * One calendar day across the years, as a story: each year's pictures in turn, newest year first,
 * a bar per picture filling as it shows, its description and album under it. A video plays, with
 * its sound, for its first `VIDEO_SECONDS`; one this browser cannot play shows its still. A tap on the left third steps back, anywhere else on, a
 * held press pauses; the arrows and space do the same from a keyboard. Opened full screen from the
 * memory rings (`?year=` says which year to start at); Back or Escape closes it.
 */
export default function MemoriesPage() {
  const { day = '' } = useParams();
  const [searchParams] = useSearchParams();
  const surface = useSurface();
  const { data, loading } = useCommand<DayInHistory>(`dayinhistory ${day} --years all --per-year ${PER_YEAR} --captions`);

  const years = useMemo(() => (data?.years ?? []).filter((year) => year.items.length > 0), [data]);
  const startYear = Number(searchParams.get('year'));
  const [yearIndex, setYearIndex] = useState<number | null>(null);
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const [muted, setMuted] = useState(false);
  /** Videos this browser could not play, by path. */
  const [unplayable, setUnplayable] = useState<ReadonlySet<string>>(new Set());
  /** How the video of the slide `key` stands: its length, and whether it waits for more of the file. */
  const [video, setVideo] = useState<{ key: string; seconds?: number; buffering: boolean } | null>(null);
  const pressRef = useRef<{ at: number; held: boolean; timer: number } | null>(null);

  // Start at the year the ring was for, once the answer is in.
  useEffect(() => {
    if (yearIndex !== null || years.length === 0) return;
    setYearIndex(Math.max(0, years.findIndex((year) => year.year === startYear)));
  }, [years, startYear, yearIndex]);

  useWakeLock(!paused);

  const current = yearIndex === null ? undefined : years[yearIndex];
  const items = useMemo(() => (current?.items ?? []).map((item) => mediaItemFrom(item)), [current]);
  const item = items[index];

  // The picture showing, and under it the one before, kept until the new one has loaded: then the
  // two cross-fade, so a slide never cuts to black while its picture is on the way, and the old
  // one's edges never show round a new one of another shape.
  const [layers, setLayers] = useState<Layer[]>([]);
  const plays = item?.type === 'video' && !unplayable.has(item.path);
  const slide = useMemo(
    () =>
      item && current
        ? {
          key: `${current.year}/${index}${plays ? '/video' : ''}`,
          ...slideSource(item),
          ...(plays ? { video: item.fullUrl } : {}),
          variant: index % 2 ? 'b' as const : 'a' as const,
        }
        : undefined,
    [item, current, index, plays],
  );
  useEffect(() => {
    if (!slide) return;
    setLayers((previous) => {
      if (previous.at(-1)?.key === slide.key) return previous;
      const shown = previous.filter((layer) => layer.loaded).at(-1);
      return [...(shown ? [shown] : []), { ...slide, loaded: false }];
    });
  }, [slide]);
  // Two frames on, so a picture fetched ahead, which loads the moment it mounts, is still drawn
  // hidden once and fades in rather than cutting.
  const markLoaded = (key: string) =>
    requestAnimationFrame(() => requestAnimationFrame(() => setLayers((previous) => previous.map((layer) => (layer.key === key ? { ...layer, loaded: true } : layer)))));
  // Once the two have cross-faded, the old one goes.
  const settled = layers.length > 1 && layers.at(-1)?.loaded ? layers.at(-1)?.key : undefined;
  useEffect(() => {
    if (!settled) return;
    const timer = globalThis.setTimeout(() => setLayers((previous) => previous.slice(-1)), FADE_MS);
    return () => globalThis.clearTimeout(timer);
  }, [settled]);
  // Until the picture is in, its bar waits too, so a slow one still gets its full time.
  const playback = video && video.key === slide?.key ? video : undefined;
  const waiting = layers.at(-1)?.key !== slide?.key || layers.at(-1)?.loaded !== true || playback?.buffering === true;
  const seconds = plays ? Math.min(playback?.seconds ?? VIDEO_SECONDS, VIDEO_SECONDS) : SLIDE_SECONDS;

  const step = (direction: 1 | -1) => {
    if (yearIndex === null) return;
    if (direction === 1 && index < items.length - 1) return setIndex(index + 1);
    if (direction === -1 && index > 0) return setIndex(index - 1);
    const nextYear = yearIndex + direction;
    if (nextYear < 0) return setIndex(0);
    if (nextYear >= years.length) return surface.close();
    setYearIndex(nextYear);
    setIndex(direction === 1 ? 0 : years[nextYear].items.length - 1);
  };

  useShortcutHelp('Memories', [
    { keys: '→', label: 'Next picture' },
    { keys: '←', label: 'Previous picture' },
    { keys: 'space', label: 'Pause or play' },
    { keys: 'm', label: 'Mute or unmute the videos' },
    { keys: 'Esc', label: 'Close' },
  ]);
  useHotkeys([
    ['ArrowRight', () => step(1)],
    ['ArrowLeft', () => step(-1)],
    ['space', () => setPaused((value) => !value)],
    ['m', () => setMuted((value) => !value)],
  ]);

  const press = () => {
    const timer = globalThis.setTimeout(() => {
      if (pressRef.current) pressRef.current.held = true;
      setPaused(true);
    }, HOLD_MS);
    pressRef.current = { at: Date.now(), held: false, timer };
  };
  const release = (direction: 1 | -1) => {
    const pressed = pressRef.current;
    pressRef.current = null;
    if (!pressed) return;
    globalThis.clearTimeout(pressed.timer);
    if (pressed.held) setPaused(false);
    else step(direction);
  };

  // The next two pictures are fetched and decoded while this one shows, from the same `src` and
  // `srcset` the story draws them with, so the browser picks the same file for both.
  const nextYearFirst = years[(yearIndex ?? 0) + 1]?.items[0];
  const ahead = [items[index + 1], items[index + 2] ?? (nextYearFirst && mediaItemFrom(nextYearFirst))].filter((entry): entry is MediaItem => Boolean(entry));
  const aheadKey = ahead.map((entry) => entry.path).join('\n');
  useEffect(() => {
    const images = ahead.map((entry) => {
      const { src, srcSet } = slideSource(entry);
      const image = aheadImage();
      if (srcSet) image.srcset = srcSet;
      image.src = src;
      image.decode().catch(() => {});
      return image;
    });
    return () => images.forEach((image) => image.remove());
    // `ahead` is a fresh array each render; its paths say when it changed.
  }, [aheadKey]);
  const [month, dayOfMonth] = day.split('-').map(Number);

  const openAll = () => {
    const all = years.flatMap((year) => year.items).map((entry) => mediaItemFrom(entry));
    openMediaAt(Math.max(0, all.findIndex((entry) => entry.path === item?.path)), all);
  };

  if (loading || (years.length > 0 && !item)) {
    return (
      <Box className='mrx-story' data-loading>
        <PageLoader label='Loading memories…' />
      </Box>
    );
  }

  if (!item || !current) {
    return (
      <Box className='mrx-story'>
        <Text c='gray.4'>Nothing was taken on this day in earlier years.</Text>
        <Button variant='default' onClick={surface.close} mt='md'>Close</Button>
      </Box>
    );
  }

  return (
    <Box className='mrx-story' data-paused={paused || undefined} data-waiting={waiting || undefined}>
      {layers.map((layer, i) => {
        const leaving = i < layers.length - 1 && layers.at(-1)?.loaded === true;
        return layer.video
          ? (
            <StoryVideo
              key={layer.key}
              className='mrx-story-image'
              src={layer.video}
              poster={layer.src}
              loaded={layer.loaded}
              leaving={leaving}
              playing={layer.key === slide?.key && layer.loaded && !paused}
              muted={muted}
              onReady={(length) => {
                setVideo({ key: layer.key, seconds: length, buffering: false });
                markLoaded(layer.key);
              }}
              onBuffering={(buffering) => setVideo((previous) => (previous?.key === layer.key ? { ...previous, buffering } : previous))}
              onSoundRefused={() => setMuted(true)}
              onFailed={() => layer.key === slide?.key && setUnplayable((previous) => new Set(previous).add(item.path))}
            />
          )
          : (
            <img
              key={layer.key}
              className={`mrx-story-image mrx-lightbox-ken-burns mrx-lightbox-ken-burns-${layer.variant}`}
              data-loaded={layer.loaded || undefined}
              data-leaving={leaving || undefined}
              style={{ animationDuration: `${SLIDE_SECONDS + 1}s` }}
              src={layer.src}
              srcSet={layer.srcSet}
              alt=''
              draggable={false}
              onLoad={() => markLoaded(layer.key)}
              onError={() => markLoaded(layer.key)}
            />
          );
      })}
      {layers.every((layer) => !layer.loaded) && <Loader className='mrx-story-loader' />}

      <Box className='mrx-story-tap mrx-story-tap-back' onPointerDown={press} onPointerUp={() => release(-1)} onPointerCancel={() => release(-1)} />
      <Box className='mrx-story-tap mrx-story-tap-on' onPointerDown={press} onPointerUp={() => release(1)} onPointerCancel={() => release(1)} />

      <StoryCaption media={current.items[index]} />

      <Box className='mrx-story-top'>
        <Box className='mrx-story-progress'>
          {items.map((entry, i) => (
            <span key={entry.path}>
              <i
                data-state={i < index ? 'done' : i === index ? 'now' : 'next'}
                style={i === index ? { animationDuration: `${seconds}s` } : undefined}
                onAnimationEnd={i === index ? () => step(1) : undefined}
              />
            </span>
          ))}
        </Box>
        <Group justify='space-between' wrap='nowrap' mt='sm'>
          <Box>
            <Text fw={700} c='white'>{yearsAgo(new Date().getFullYear() - current.year)}</Text>
            <Text size='sm' c='gray.3'>{dayOfMonth} {MONTHS[month - 1]} {current.year}</Text>
          </Box>
          <Group gap='xs' wrap='nowrap'>
            {plays && (
              <Tooltip label={muted ? 'Unmute (m)' : 'Mute (m)'} withArrow>
                <ActionIcon variant='subtle' color='gray.0' size='lg' onClick={() => setMuted((value) => !value)} aria-label={muted ? 'Unmute' : 'Mute'}>
                  <TablerIcon name={muted ? 'volume-off' : 'volume'} size={20} />
                </ActionIcon>
              </Tooltip>
            )}
            <Tooltip label={paused ? 'Play (space)' : 'Pause (space)'} withArrow>
              <ActionIcon variant='subtle' color='gray.0' size='lg' onClick={() => setPaused((value) => !value)} aria-label={paused ? 'Play' : 'Pause'}>
                <TablerIcon name={paused ? 'player-play' : 'player-pause'} size={20} />
              </ActionIcon>
            </Tooltip>
            <Tooltip label='Open in the lightbox' withArrow>
              <ActionIcon variant='subtle' color='gray.0' size='lg' onClick={openAll} aria-label='Open in the lightbox'>
                <TablerIcon name='photo-scan' size={20} />
              </ActionIcon>
            </Tooltip>
            <Tooltip label='Close (Esc)' withArrow>
              <ActionIcon variant='subtle' color='gray.0' size='lg' onClick={surface.close} aria-label='Close'>
                <TablerIcon name='x' size={20} />
              </ActionIcon>
            </Tooltip>
          </Group>
        </Group>
      </Box>
    </Box>
  );
}
