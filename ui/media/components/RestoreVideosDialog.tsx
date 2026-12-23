import { Alert, Button, Checkbox, Stack, Text } from '@mantine/core';
import { useEffect, useState } from 'react';
import { Dialog, DialogActions, TablerIcon } from '@ein/ui/components';
import { countOf } from '@ein/ui/lib';
import { notify } from '@ein/ui/signals';
import { queueRestorations } from '../lib/restore-queue.ts';
import { StrengthSlider } from './RestoreDialog.tsx';

type Props = {
  opened: boolean;
  onClose: () => void;
  /** The videos to restore. */
  paths: string[];
  /** How many other files the selection held, left out. */
  skipped?: number;
  /** After they are queued. */
  onQueued?: () => void;
};

/**
 * What to restore in videos, such as digitised tapes and 8 mm films: their noise, their shake. A
 * video takes minutes to an hour, so nobody waits for it: each is restored in the media pool
 * (`file-restore --queue`) and its copy appears among its versions, to compare and keep or discard.
 */
export function RestoreVideosDialog({ opened, onClose, paths, skipped = 0, onQueued }: Props) {
  const [grain, setGrain] = useState(true);
  const [strength, setStrength] = useState(0.5);
  const [steady, setSteady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!opened) return;
    setGrain(true);
    setStrength(0.5);
    setSteady(false);
    setError(null);
  }, [opened, paths[0]]);

  const nothing = !grain && !steady;
  const queue = async () => {
    if (busy || nothing) return;
    setBusy(true);
    setError(null);
    try {
      const flags = [grain && `--grain ${strength}`, steady && '--steady'].filter(Boolean).join(' ');
      const { queued, refused } = await queueRestorations(paths, flags);
      onClose();
      notify({
        message: refused.length > 0
          ? `${countOf(queued, 'video', 'videos')} queued to restore, ${refused.length} refused: ${refused[0]}`
          : `${countOf(queued, 'video', 'videos')} queued to restore. ${
            queued === 1 ? "The restored copy appears among the video's versions." : 'Each gets a restored copy among its versions.'
          }`,
        color: queued === 0 ? 'red' : refused.length > 0 ? 'yellow' : undefined,
      });
      onQueued?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      opened={opened}
      onClose={() => !busy && onClose()}
      title='Restore'
      subtitle={paths.length === 1 ? paths[0].split('/').pop() : countOf(paths.length, 'video', 'videos')}
      icon='wand'
      pattern='media'
      size='md'
      onSubmit={queue}
    >
      <Stack gap='md'>
        <Text size='sm' c='dimmed'>
          {paths.length === 1
            ? 'The video is restored in the background, which takes from a minute to about as long as it plays. It is not changed itself: the restored copy is kept beside it, among its versions, to compare and keep or discard.'
            : 'The videos are restored in the background, one after another, each in from a minute to about as long as it plays. They are not changed themselves: each restored copy is kept beside its video, among its versions, to compare and keep or discard.'}
        </Text>
        {skipped > 0 && <Text size='sm' c='dimmed'>{countOf(skipped, 'file', 'files')} of the selection cannot be restored and {skipped === 1 ? 'is' : 'are'} left out.</Text>}
        <Stack gap={6}>
          <Checkbox
            checked={grain}
            onChange={(event) => setGrain(event.currentTarget.checked)}
            disabled={busy}
            label='Grain and noise'
            description='Smooths the noise of a tape and the grain of a film. The stronger, the more fine detail goes with it.'
          />
          {grain && <StrengthSlider value={strength} onChange={setStrength} disabled={busy} />}
        </Stack>
        <Checkbox
          checked={steady}
          onChange={(event) => setSteady(event.currentTarget.checked)}
          disabled={busy}
          label='Shaky picture'
          description='Steadies a film that jumps in the projector or a hand-held camera. The picture is enlarged by up to a tenth to hide its moving edges, so a little is lost at the sides.'
        />
        {error && <Alert color='red' icon={<TablerIcon name='alert-circle' size={16} />}>{error}</Alert>}
      </Stack>
      <DialogActions>
        <Button variant='default' onClick={onClose} disabled={busy}>Cancel</Button>
        <Button type='submit' loading={busy} disabled={nothing}>Restore</Button>
      </DialogActions>
    </Dialog>
  );
}
