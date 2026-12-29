import { useEffect, useRef } from 'react';
import { useVolume } from '@ein/ui/hooks';

type StoryVideoProps = {
  src: string;
  poster: string;
  className: string;
  /** Drawn; it fades in once it is. */
  loaded: boolean;
  /** The one before, fading out. */
  leaving: boolean;
  playing: boolean;
  muted: boolean;
  /** Its first frame is in; its length in seconds, when the file tells. */
  onReady: (seconds: number | undefined) => void;
  /** It stopped to wait for more of the file, or went on. */
  onBuffering: (buffering: boolean) => void;
  /** The browser lets it play only without sound. */
  onSoundRefused: () => void;
  /** It cannot be played here. */
  onFailed: () => void;
};

/** A video in the memories' story: no controls of its own, playing while the story does, at the volume of EiN's other players. */
export function StoryVideo({ src, poster, className, loaded, leaving, playing, muted, onReady, onBuffering, onSoundRefused, onFailed }: StoryVideoProps) {
  const ref = useRef<HTMLVideoElement>(null);
  useVolume(ref);

  useEffect(() => {
    if (ref.current) ref.current.muted = muted;
  }, [muted]);

  useEffect(() => {
    const video = ref.current;
    if (!video) return;
    if (!playing) return video.pause();
    video.play().catch((error: unknown) => {
      if (error instanceof DOMException && error.name === 'NotAllowedError' && !video.muted) onSoundRefused();
    });
    // Muted once the sound was refused, it is asked again.
  }, [playing, muted]);

  return (
    <video
      ref={ref}
      className={className}
      data-loaded={loaded || undefined}
      data-leaving={leaving || undefined}
      src={src}
      poster={poster || undefined}
      playsInline
      preload='auto'
      onLoadedData={(event) => onReady(Number.isFinite(event.currentTarget.duration) ? event.currentTarget.duration : undefined)}
      onWaiting={() => onBuffering(true)}
      onPlaying={() => onBuffering(false)}
      onError={onFailed}
    />
  );
}
