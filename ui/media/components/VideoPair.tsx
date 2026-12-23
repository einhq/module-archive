import { SimpleGrid, Stack, Text } from '@mantine/core';
import { useEffect, useRef } from 'react';

/** How far the copy may drift from the original, in seconds, before it is set right. */
const DRIFT_SECONDS = 0.15;

type Side = { src: string; poster?: string; label: string };

/**
 * A video beside its restored copy, both at the same moment: the original has the controls and the
 * sound, and the copy plays, pauses and seeks with it, silent. What played behind them is paused.
 */
export function VideoPair({ original, restored }: { original: Side; restored: Side }) {
  const lead = useRef<HTMLVideoElement>(null);
  const follow = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    for (const video of document.querySelectorAll('video')) {
      if (video !== lead.current && video !== follow.current) video.pause();
    }
  }, []);
  const align = (within = 0) => {
    if (!lead.current || !follow.current) return;
    follow.current.playbackRate = lead.current.playbackRate;
    if (Math.abs(follow.current.currentTime - lead.current.currentTime) > within) follow.current.currentTime = lead.current.currentTime;
  };
  const style = { display: 'block', width: '100%', height: 'auto', borderRadius: 'var(--mantine-radius-sm)' };
  return (
    <SimpleGrid cols={{ base: 1, sm: 2 }} spacing='md'>
      <Stack gap={6}>
        <video
          ref={lead}
          src={original.src}
          poster={original.poster || undefined}
          controls
          playsInline
          preload='metadata'
          aria-label={original.label}
          style={style}
          onPlay={() => {
            align();
            // A copy the browser will not play stays a still, and the original plays on.
            follow.current?.play().catch(() => {});
          }}
          onPause={() => {
            follow.current?.pause();
            align();
          }}
          onSeeking={() => align()}
          onRateChange={() => align()}
          onTimeUpdate={() => align(DRIFT_SECONDS)}
        />
        <Text size='sm' c='dimmed'>{original.label}</Text>
      </Stack>
      <Stack gap={6}>
        <video ref={follow} src={restored.src} poster={restored.poster || undefined} muted playsInline preload='metadata' aria-label={restored.label} style={style} />
        <Text size='sm' c='dimmed'>{restored.label}</Text>
      </Stack>
    </SimpleGrid>
  );
}
