import { ActionIcon } from '@mantine/core';
import { SelectionActionButton, TablerIcon, useSelectionBar } from '@ein/ui/components';
import { type MediaSelection, useAccessIds } from '@ein/ui/hooks';
import { bumpDerivativeVersion, canWriteEach, countOf, forgetAspect } from '@ein/ui/lib';
import { execCommand, type MediaItem, notifyProgress } from '@ein/ui/signals';
import { type OrientationChange, turnCommand } from '../hooks/useMediaDetails.ts';

type Turn = {
  key: string;
  icon: string;
  label: string;
  change: OrientationChange;
  /** What the progress toast calls the work, and what it says was done. */
  doing: string;
  done: string;
};

const TURNS: Turn[] = [
  { key: 'rotate-left', icon: 'rotate-2', label: 'Rotate left', change: { rotate: 'ccw' }, doing: 'Rotating left', done: 'rotated left' },
  { key: 'rotate-right', icon: 'rotate-clockwise-2', label: 'Rotate right', change: { rotate: 'cw' }, doing: 'Rotating right', done: 'rotated right' },
  { key: 'mirror', icon: 'flip-horizontal', label: 'Mirror horizontally', change: { mirror: 'toggle' }, doing: 'Mirroring', done: 'mirrored' },
];

/**
 * The run under way and those behind it. A turn is relative to how the file stands when it runs,
 * so two runs over the same files never overlap.
 */
let lastRun: Promise<void> = Promise.resolve();

/** Turn the files one after another, followed by a progress toast whose Cancel stops after the one in flight. */
function turnFiles(paths: string[], turn: Turn, leftOut: number): void {
  let stopping = false;
  let turned = 0;
  let failed = 0;
  let firstError = '';
  const progressLine = () => `${turn.doing}: ${turned + failed} of ${countOf(paths.length, 'file', 'files')}`;
  const toast = notifyProgress({
    message: progressLine(),
    progress: 0,
    action: {
      label: 'Cancel',
      onClick: () => {
        stopping = true;
        toast.update({ message: `${progressLine()} · stopping`, action: null });
      },
    },
  });

  lastRun = lastRun.then(async () => {
    for (const path of paths) {
      if (stopping) break;
      try {
        await execCommand(turnCommand(path, turn.change));
        turned++;
      } catch (err) {
        failed++;
        firstError ||= err instanceof Error ? err.message : String(err);
      }
      // The renditions are rewritten under the same URLs, and a quarter turn swaps the axes the
      // grid measured.
      forgetAspect(path);
      bumpDerivativeVersion(path);
      toast.update({ message: stopping ? `${progressLine()} · stopping` : progressLine(), progress: (turned + failed) / paths.length });
    }

    toast.finish({
      message: [
        `${countOf(turned, 'file', 'files')} ${turn.done}${stopping ? ' (stopped)' : ''}`,
        ...(leftOut > 0 ? [`${leftOut} left out: only photos and videos can be turned`] : []),
        ...(failed > 0 ? [`${failed} failed: ${firstError}`] : []),
      ].join('; '),
      color: failed === 0 ? undefined : turned > 0 ? 'yellow' : 'red',
    });
  });
}

/**
 * Rotate left, rotate right and mirror for a selection, as icons in the bar and as items in its
 * folded menu. The selection stays, so the same files can be turned again; a turn asked for while
 * another runs waits for it.
 *
 * Offered when the selection holds a photo or a video and the reader may change every one; the
 * other files of the selection are left out, which the toast says.
 */
export function TurnAction({ selection, items }: { selection: MediaSelection; items: MediaItem[] }) {
  const access = useAccessIds();
  const { layout } = useSelectionBar();
  const selected = items.filter((item) => selection.selected.has(item.path));
  const turnable = selected.filter((item) => item.type === 'photo' || item.type === 'video');
  if (turnable.length === 0 || !canWriteEach(turnable, access)) return null;

  const apply = (turn: Turn) => turnFiles(turnable.map((item) => item.path), turn, selected.length - turnable.length);

  if (layout === 'menu') {
    return TURNS.map((turn) => (
      <SelectionActionButton key={turn.key} icon={<TablerIcon name={turn.icon} size={14} />} onClick={() => apply(turn)}>
        {turn.label}
      </SelectionActionButton>
    ));
  }
  return (
    <ActionIcon.Group>
      {TURNS.map((turn) => (
        <ActionIcon key={turn.key} size={30} variant='light' title={turn.label} aria-label={turn.label} onClick={() => apply(turn)}>
          <TablerIcon name={turn.icon} size={14} />
        </ActionIcon>
      ))}
    </ActionIcon.Group>
  );
}
