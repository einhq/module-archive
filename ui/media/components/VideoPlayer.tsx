import { ActionIcon, Menu, Tooltip } from '@mantine/core';
import { TablerIcon, VideoPlayer as Player } from '@ein/ui/components';
import { bust, chapterSeek, displayDims, fileUrl, posterUrl, VIDEO_SOURCE_TYPE } from '@ein/ui/lib';
import { type MediaItem, notify } from '@ein/ui/signals';
import { type ReactNode, type Ref, useCallback, useEffect, useRef, useState } from 'react';
import type { MediaDetails } from '@archive/media/api';
import { useNearbyCaptions, useNearbyPlayback } from '../hooks/useNearbyPlayback.ts';
import { type PlayerTranscript, transcriptLabel, useSubtitles } from '../hooks/useSubtitles.ts';
import { inLightbox } from '../lib/lightbox-keys.ts';
import { ZOOM_ANIMATION } from '../lib/lightbox-zoom.ts';
import { speakerColor, speakerLabel } from '../lib/vtt.ts';
import { attachPlayback, publishPosition } from '../signals/playback.ts';
import { ChapterEditRow, ChapterMarks } from './ChapterEditor.tsx';

/** The rendition's picture alone, to tell a browser without AV1 from one without the sound's codec. */
const AV1_ONLY = 'video/mp4; codecs="av01.0.08M.08"';

/** Why the video does not play, in the viewer's terms. */
function failureText(video: HTMLVideoElement, rendition: boolean): string {
  if (rendition && video.canPlayType(VIDEO_SOURCE_TYPE) === '') {
    return video.canPlayType(AV1_ONLY) === ''
      ? 'This browser or camera cannot play AV1, the format this video is in.'
      : 'This browser cannot play the format this video is in.';
  }
  return 'This rendition could not be played. It may still be transcoding.';
}

type VideoPlayerProps = {
  media: MediaItem;
  /** The lightbox's cache-buster for this file's renditions. */
  reloadToken: number;
  /** Hands the element to the lightbox, whose zoom, face boxes and details sheet measure it. */
  videoRef: (el: HTMLVideoElement | null) => void;
  /**
   * The lightbox's zoom of the picture, about the player's centre; `animate` glides to it. It moves
   * the picture, and the controls and subtitles follow the picture's edge as far as the view's.
   */
  zoom?: { scale: number; x: number; y: number; animate: boolean };
  /** What is drawn on the picture and moves with it under the zoom: the face boxes. */
  pictureOverlay?: ReactNode;
  /** The transcript's language and voices, when the video has one. */
  transcript?: PlayerTranscript;
  /** The video's storyboard sheet and where to fetch it, for the frame shown over the timeline. */
  storyboard?: NonNullable<MediaDetails['storyboard']> & { url: string };
  /** Where the video's chapters start, the first at 0: its cuts. */
  chapters?: number[];
  /** Sets cuts by hand: removes the one at `remove`, adds one at `add`. Absent for who may not. */
  onEditChapters?: (edit: { add?: number; remove?: number }) => Promise<void>;
  /**
   * A phone's layout: the transport over the middle of the picture, larger targets, no mute, and
   * no fullscreen button but to leave one: the lightbox's bar has it (`fullscreenToggle`).
   */
  compact: boolean;
  /**
   * Takes the toggle of the player's own fullscreen, for the lightbox's button and the phone's turn;
   * `lock` turns the screen sideways for a wide video.
   */
  fullscreenToggle?: Ref<(lock: boolean) => void>;
  /** The lightbox is in fullscreen around the player: its button is the way out of that one. */
  inFullscreen?: boolean;
  slideshow: boolean;
  /** Boxes are being drawn on the paused picture: no play button lies over it, the bar's is enough. */
  drawing?: boolean;
  /** Off while a dialog over the lightbox has the keys. */
  keysEnabled: boolean;
  /** In a slideshow, how much of the player's bottom edge the information bar lies over. */
  coveredBottom: number;
  onEnded?: () => void;
  /** It cannot play on its own: the browser wants a gesture first, or the video failed. */
  onStalled?: () => void;
  /** It started, or started again. */
  onPlay?: () => void;
  /** It waits to be played rather than starting by itself: a paused slideshow came to it. */
  held?: boolean;
};

/**
 * The lightbox's video arm: the kit's `VideoPlayer` with what the lightbox adds to it.
 *
 * That is the zoom and the face boxes on the picture, subtitles that say who is speaking, chapters
 * set by hand, a screen near the browser that plays the file instead, and a slideshow, which shows
 * no controls.
 */
export function VideoPlayer({
  media,
  reloadToken,
  videoRef,
  zoom,
  pictureOverlay,
  transcript,
  storyboard,
  chapters,
  onEditChapters,
  compact,
  fullscreenToggle,
  inFullscreen = false,
  slideshow,
  drawing = false,
  keysEnabled,
  coveredBottom,
  onEnded,
  onStalled,
  onPlay,
  held = false,
}: VideoPlayerProps) {
  const videoElRef = useRef<HTMLVideoElement | null>(null);
  const sourceRef = useRef<HTMLSourceElement | null>(null);
  const attachVideo = useCallback((el: HTMLVideoElement | null) => {
    videoElRef.current = el;
    videoRef(el);
  }, [videoRef]);
  const onStalledRef = useRef(onStalled);
  onStalledRef.current = onStalled;

  const [failure, setFailure] = useState<string | null>(null);
  useEffect(() => {
    const video = videoElRef.current;
    const source = sourceRef.current;
    if (!video) return;
    // A `<source>` that fails reports it on itself, not on the video; a decode failure on the video.
    const fail = () => {
      setFailure(failureText(video, media.hasDerivatives));
      onStalledRef.current?.();
    };
    video.addEventListener('error', fail);
    source?.addEventListener('error', fail);
    return () => {
      video.removeEventListener('error', fail);
      source?.removeEventListener('error', fail);
    };
  }, [media.hasDerivatives]);

  const nearby = useNearbyPlayback(media, videoElRef);

  const transcriptUrl = bust(`${fileUrl(media.path)}/metadata/transcript`, reloadToken);
  const { on: subtitles, toggle: toggleSubtitles, setPreference, lineAt, namedVoices } = useSubtitles(transcript, transcriptUrl);
  useNearbyCaptions(nearby.here && transcript !== undefined, subtitles);
  const subtitleLine = (seconds: number): ReactNode => {
    const cue = lineAt(seconds);
    return cue && (
      <>
        {namedVoices && cue.speaker && (
          <b style={{ color: `var(--mantine-color-${speakerColor(cue.speaker.speaker)}-4)`, marginRight: '0.4em' }}>{speakerLabel(cue.speaker)}</b>
        )}
        {cue.text}
      </>
    );
  };

  // --- chapters: one start is no chapters at all
  const starts = chapters && chapters.length > 1 ? chapters : undefined;
  const [editingChapters, setEditingChapters] = useState(false);
  const editing = editingChapters && onEditChapters !== undefined && !slideshow;
  const [savingChapters, setSavingChapters] = useState(false);
  /** Writes an edit, then goes to `goTo`, so the chapter just set is the one the buttons act on. */
  const editChapters = async (edit: { add?: number; remove?: number }, seek?: (seconds: number) => void, goTo?: number) => {
    if (!onEditChapters) return;
    setSavingChapters(true);
    try {
      await onEditChapters(edit);
      if (goTo !== undefined) seek?.(chapterSeek(goTo));
    } catch (err) {
      notify({ color: 'red', message: err instanceof Error ? err.message : String(err) });
    } finally {
      setSavingChapters(false);
    }
  };
  const editLabel = editing ? 'Done editing chapters' : 'Edit chapters';

  const dims = displayDims(media);

  return (
    <Player
      videoRef={attachVideo}
      video={{
        preload: 'metadata',
        // Not `media.thumbnailUrl`: that is the 320 square *crop*, and a centre-cropped poster
        // under a contain-fitted video is the wrong picture in the wrong shape.
        poster: bust(posterUrl(media.path, media.type, media.hasDerivatives, dims), reloadToken),
      }}
      aspect={dims && dims.width / dims.height}
      duration={media.duration}
      startAt={nearby.here ? undefined : media.atSeconds}
      autoPlay={!nearby.casting && !held}
      failure={failure}
      remote={{ waiting: nearby.waiting, toggle: nearby.casting && !nearby.here ? nearby.castHere : nearby.waiting ? nearby.pauseWaiting : undefined }}
      subtitles={transcript && {
        on: subtitles,
        line: subtitleLine,
        toggle: toggleSubtitles,
        label: transcriptLabel(transcript.language),
        onNativeChoice: (on) => setPreference(on ? 'on' : 'off'),
      }}
      storyboard={storyboard}
      chapters={chapters}
      compact={compact}
      zoom={zoom && { scale: zoom.scale, x: zoom.x, y: zoom.y, transition: zoom.animate ? ZOOM_ANIMATION : undefined }}
      pictureOverlay={pictureOverlay}
      fullscreenToggle={fullscreenToggle}
      inFullscreen={inFullscreen}
      controls={!slideshow}
      bigPlay={!drawing}
      keysEnabled={keysEnabled}
      ownKeys={inLightbox}
      coveredBottom={slideshow ? coveredBottom : 0}
      // The transcript panel follows the playhead, and seeks.
      onPosition={publishPosition}
      onAttach={attachPlayback}
      onEnded={onEnded}
      onStalled={onStalled}
      onPlay={onPlay}
      // Editing the chapters holds the controls, as an open menu does, and makes the bar tall.
      pinned={editing}
      tallBar={editing}
      aboveTimeline={editing
        ? ({ transport }) => (
          <ChapterEditRow
            starts={starts ?? [0]}
            duration={transport.duration}
            position={transport.position}
            busy={savingChapters}
            compact={compact}
            onAdd={() => void editChapters({ add: videoElRef.current?.currentTime ?? transport.position })}
            onMove={(from, to) => void editChapters({ remove: from, add: to }, transport.seek, to)}
            onRemove={(start) => void editChapters({ remove: start })}
            onDone={() => setEditingChapters(false)}
          />
        )
        : undefined}
      overTimeline={editing && starts
        ? ({ transport, onPoint }) => (
          <ChapterMarks
            starts={starts}
            transport={transport}
            busy={savingChapters}
            onPoint={onPoint}
            onJump={(start) => transport.seek(chapterSeek(start))}
            onMove={(from, to) => void editChapters({ remove: from, add: to }, transport.seek, to)}
          />
        )
        : undefined}
      buttons={onEditChapters && !compact
        ? ({ buttonSize, iconSize }) => (
          <Tooltip label={editLabel} withArrow>
            <ActionIcon variant='subtle' color='gray' size={buttonSize} onClick={() => setEditingChapters(!editing)} aria-label='Edit chapters' aria-pressed={editing}>
              <TablerIcon name='bookmark-edit' size={iconSize} color='white' />
            </ActionIcon>
          </Tooltip>
        )
        : undefined}
      menuItems={onEditChapters && <Menu.Item leftSection={<TablerIcon name='bookmark-edit' size={18} />} onClick={() => setEditingChapters(!editing)}>{editLabel}</Menu.Item>}
    >
      {/* Without a rendition the original plays as whatever it is; only the rendition is known to be AV1. */}
      <source ref={sourceRef} src={bust(media.fullUrl, reloadToken)} type={media.hasDerivatives ? VIDEO_SOURCE_TYPE : undefined} />
      {transcript && <track kind='subtitles' src={transcriptUrl} srcLang={transcript.language ?? 'und'} label={transcriptLabel(transcript.language)} />}
    </Player>
  );
}
