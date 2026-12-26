import { TablerIcon } from '@ein/ui/components';
import { formatClock } from '@ein/ui/lib';
import { ActionIcon, Button, Group, Stack, Text, Tooltip } from '@mantine/core';
import { type PointerEvent, useRef, useState } from 'react';
import type { MediaTransport } from '../hooks/useMediaTransport.ts';
import { canStartChapter, chapterIndex, movedStart } from '../lib/chapters.ts';
import { timeAtClientX } from '../lib/transport.ts';

/** How far the earlier and later buttons move a chapter's start, in seconds. */
const NUDGE_SECONDS = 0.5;

/** How far a pointer travels, in pixels, before a press on a mark is a drag rather than a click. */
const DRAG_PX = 3;

type Drag = { from: number; x: number; to: number | null };

/**
 * A mark over the timeline at each chapter's start, to drag it elsewhere or click to go there. The
 * picture follows the drag, so the frame the chapter will start at is what shows.
 */
export function ChapterMarks({ starts, transport, busy, onPoint, onJump, onMove }: {
  starts: number[];
  transport: MediaTransport;
  busy: boolean;
  onPoint: (seconds: number | null, clientX: number) => void;
  onJump: (start: number) => void;
  onMove: (from: number, to: number) => void;
}) {
  const laneRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const { duration } = transport;
  if (!(duration > 0)) return null;

  const begin = (event: PointerEvent<HTMLButtonElement>, from: number) => {
    if (busy || (event.pointerType === 'mouse' && event.button !== 0)) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = { from, x: event.clientX, to: null };
  };
  const move = (event: PointerEvent<HTMLButtonElement>) => {
    const held = dragRef.current;
    const lane = laneRef.current;
    if (!held || !lane) return;
    if (held.to === null && Math.abs(event.clientX - held.x) < DRAG_PX) return;
    const seconds = timeAtClientX(event.clientX, lane.getBoundingClientRect(), duration);
    if (seconds === null) return;
    const to = movedStart(starts, duration, starts.indexOf(held.from), seconds) ?? held.from;
    if (held.to === null) transport.startScrub(to, true);
    else transport.moveScrub(to);
    dragRef.current = { ...held, to };
    setDrag(dragRef.current);
    onPoint(to, event.clientX);
  };
  const end = (event: PointerEvent<HTMLButtonElement>, cancelled: boolean) => {
    const held = dragRef.current;
    if (!held) return;
    dragRef.current = null;
    setDrag(null);
    onPoint(null, event.clientX);
    if (held.to !== null) transport.endScrub();
    if (cancelled) return;
    if (held.to === null) onJump(held.from);
    else if (held.to !== held.from) onMove(held.from, held.to);
  };

  return (
    <div ref={laneRef} className='mrx-video-marks'>
      {starts.slice(1).map((start, i) => (
        <button
          type='button'
          key={start}
          data-chapter-mark={i + 2}
          className='mrx-video-mark'
          // The buttons under the timeline do the same from the keyboard.
          tabIndex={-1}
          aria-label={`Start of chapter ${i + 2}`}
          style={{ left: `${((drag?.from === start && drag.to !== null ? drag.to : start) / duration) * 100}%` }}
          onPointerDown={(event) => begin(event, start)}
          onPointerMove={move}
          onPointerUp={(event) => end(event, false)}
          onPointerCancel={(event) => end(event, true)}
        />
      ))}
    </div>
  );
}

/** The chapter editing buttons, which act on the chapter the playhead is in. */
export function ChapterEditRow({ starts, duration, position, busy, compact, onAdd, onMove, onRemove, onDone }: {
  starts: number[];
  duration: number;
  position: number;
  busy: boolean;
  compact: boolean;
  onAdd: () => void;
  onMove: (from: number, to: number) => void;
  onRemove: (start: number) => void;
  onDone: () => void;
}) {
  const index = chapterIndex(starts, position);
  const start = starts[index];
  const nudge = (direction: -1 | 1) => movedStart(starts, duration, index, start + direction * NUDGE_SECONDS);
  const canAdd = canStartChapter(starts, duration, position);
  const earlier = nudge(-1);
  const later = nudge(1);
  const button = (label: string, icon: string, disabled: boolean, onClick: () => void) => (
    <Tooltip label={label} withArrow>
      <ActionIcon variant='subtle' color='gray' size={compact ? 'xl' : 'md'} disabled={busy || disabled} onClick={onClick} aria-label={label}>
        <TablerIcon name={icon} size={compact ? 22 : 18} color='white' />
      </ActionIcon>
    </Tooltip>
  );
  const label = (
    <Text size='sm' c='gray.3' px={4} style={{ whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
      {index === 0 ? 'First chapter' : `${index + 1} at ${formatClock(start) || '0:00'}`}
    </Text>
  );
  return (
    // A phone has no room for the label beside the buttons, so it goes over them.
    <Stack data-chapter-editor gap={0} align='center'>
      {compact && label}
      <Group gap={compact ? 2 : 6} wrap='nowrap'>
        {compact
          ? button('Start a chapter here', 'plus', !canAdd, onAdd)
          : (
            <Button size='compact-sm' variant='light' color='gray' c='white' leftSection={<TablerIcon name='plus' size={16} />} disabled={busy || !canAdd} onClick={onAdd}>
              Start a chapter here
            </Button>
          )}
        {!compact && label}
        {button(`Start this chapter ${NUDGE_SECONDS} s earlier`, 'chevron-left', earlier === null, () => earlier !== null && onMove(start, earlier))}
        {button(`Start this chapter ${NUDGE_SECONDS} s later`, 'chevron-right', later === null, () => later !== null && onMove(start, later))}
        {button('Remove this chapter’s start', 'trash', index === 0, () => onRemove(start))}
        {button('Done editing chapters', 'check', false, onDone)}
      </Group>
    </Stack>
  );
}
