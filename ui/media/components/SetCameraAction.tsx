import { Alert, Button, Group, Stack, Text } from '@mantine/core';
import { useState } from 'react';
import { Dialog, DialogActions, SelectionActionButton, TablerIcon } from '@ein/ui/components';
import { countOf } from '@ein/ui/lib';
import { notify } from '@ein/ui/signals';
import { useCameras } from '../../camera/hooks/useCameras.ts';
import { type CameraSaid, sayCamera } from '../../camera/lib/link-camera.ts';
import { EntityPicker } from '../../components/EntityPicker.tsx';

type DialogProps = {
  paths: string[];
  /** The camera they are linked to now, by path, when it is known to be one. */
  current?: string;
  onClose: () => void;
  /** After it is said, before the dialog closes. */
  onDone?: (said: CameraSaid) => void;
};

/**
 * Which camera took some files: one picked from the registered ones, none of them, or, taking back
 * what was said by hand, the one each file's metadata names (`camera-link --camera`, `--none`,
 * `--clear`). Rendered while it is open.
 */
export function CameraDialog({ paths, current, onClose, onDone }: DialogProps) {
  const { cameras, loading, error: unread } = useCameras();
  const [picked, setPicked] = useState<string | null>(current ?? null);
  const [busy, setBusy] = useState<{ said: 'camera' | 'none' | 'clear'; done: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const files = countOf(paths.length, 'file', 'files');

  const say = async (said: CameraSaid) => {
    const what = typeof said === 'object' ? 'camera' : said;
    setBusy({ said: what, done: 0 });
    setError(null);
    try {
      const { linked } = await sayCamera(paths, said, (done) => setBusy({ said: what, done }));
      const name = typeof said === 'object' ? cameras.find((camera) => camera.path === said.camera)?.name ?? 'the camera' : '';
      notify({
        message: name
          ? `${files} linked to ${name}`
          : said === 'none'
          ? `${files} taken by none of the cameras`
          : `${files} matched again, ${linked.toLocaleString()} linked to a camera`,
        color: 'green',
      });
      onDone?.(said);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(null);
    }
  };

  return (
    <Dialog
      opened
      onClose={() => !busy && onClose()}
      title={paths.length === 1 ? 'Which camera took this?' : 'Which camera took these?'}
      subtitle={files}
      icon='camera'
      pattern='camera'
      size='md'
    >
      <Stack gap='md'>
        {!loading && cameras.length === 0 && !unread ? <Text size='sm' c='dimmed'>No camera is registered yet.</Text> : (
          <EntityPicker
            kind='camera'
            label='Camera'
            data-autofocus
            openOnFocus={false}
            data={cameras.map((camera) => ({ value: camera.path, label: camera.name })).sort((a, b) => a.label.localeCompare(b.label))}
            value={picked}
            onChange={setPicked}
            disabled={busy !== null}
          />
        )}
        <Group gap='xs'>
          <Button size='compact-sm' variant='subtle' color='gray' loading={busy?.said === 'none'} disabled={busy !== null} onClick={() => void say('none')}>
            None of these cameras
          </Button>
          <Button size='compact-sm' variant='subtle' color='gray' loading={busy?.said === 'clear'} disabled={busy !== null} onClick={() => void say('clear')}>
            {paths.length === 1 ? 'What the file says' : 'What the files say'}
          </Button>
        </Group>
        {(error ?? unread?.message) && <Alert color='red' variant='light' icon={<TablerIcon name='alert-circle' size={16} />}>{error ?? unread?.message}</Alert>}
      </Stack>
      <DialogActions
        hint={busy && paths.length > 1
          ? `${busy.done.toLocaleString()} of ${files} done`
          : `${paths.length === 1 ? 'It gets' : 'They get'} the camera's owner, and the date is read by its time zone and clock.`}
      >
        <Button variant='default' onClick={onClose} disabled={busy !== null}>Cancel</Button>
        <Button onClick={() => picked && void say({ camera: picked })} loading={busy?.said === 'camera'} disabled={!picked || busy !== null}>Set camera</Button>
      </DialogActions>
    </Dialog>
  );
}

/** Say which camera took the selected files (`CameraDialog`). */
export function SetCameraAction({ paths, onDone }: { paths: string[]; onDone?: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <SelectionActionButton icon={<TablerIcon name='camera' size={14} />} onClick={() => setOpen(true)} disabled={paths.length === 0}>
        Camera…
      </SelectionActionButton>
      {open && <CameraDialog paths={paths} onClose={() => setOpen(false)} onDone={onDone} />}
    </>
  );
}
