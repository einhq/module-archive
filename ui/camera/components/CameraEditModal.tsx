import { Alert, Button } from '@mantine/core';
import { useEffect, useState } from 'react';
import { DetailsAndAccess, Dialog, DialogActions, NodeAccessFields, TablerIcon } from '@ein/ui/components';
import { useNodeAccess } from '@ein/ui/hooks';
import { useLabelsDraft } from '../../components/NodeLabels.tsx';
import { saveAccess } from '../../lib/save-access.ts';
import type { CameraDetail, CameraSaved } from '../hooks/useCamera.ts';
import type { CameraFields as Fields } from '../lib/camera-changes.ts';
import { CameraFields, cameraProblem } from './CameraFields.tsx';

type CameraEditModalProps = {
  opened: boolean;
  onClose: () => void;
  camera: CameraDetail;
  /** `useCamera().save`: writes the settings, and says where the camera is and how many files a changed fingerprint linked and a changed policy re-dated. */
  save: (fields: Fields) => Promise<CameraSaved>;
  /** After a save, with where the camera is, at another path when its name changed, and what it did to the linked files when it did anything. */
  onSaved: (path: string, message?: string) => void;
};

/** A camera's settings (`CameraFields`), and who has access to it on a tab of its own, saved last. */
export function CameraEditModal({ opened, onClose, camera, save, onSaved }: CameraEditModalProps) {
  const [draft, setDraft] = useState<Fields>({ ...camera });
  const labels = useLabelsDraft(camera.path, opened);
  const access = useNodeAccess(camera.path, { enabled: opened });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!opened) return;
    setDraft({ ...camera });
    setError(null);
  }, [opened]);

  const submit = async () => {
    if (busy) return;
    const problem = cameraProblem(draft);
    setError(problem ?? null);
    if (problem) return;
    setBusy(true);
    try {
      await labels.save();
      // After the labels, since the camera's path follows its name.
      const { path, relink } = await save(draft);
      await saveAccess(access, camera.path, path);
      const files = (n: number) => `${n.toLocaleString()} file${n === 1 ? '' : 's'}`;
      onSaved(
        path,
        relink && relink.linked > 0
          ? `Linked ${files(relink.linked)}${relink.retimed > 0 ? ` and updated dates on ${relink.retimed.toLocaleString()}` : ''}.`
          : relink && relink.retimed > 0
          ? draft.digitizer && !camera.digitizer ? `Removed scanner dates from ${files(relink.retimed)}.` : `Re-dated ${files(relink.retimed)}.`
          : undefined,
      );
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog opened={opened} onClose={() => !busy && onClose()} title='Edit camera' subtitle={camera.name} icon='pencil' pattern='camera' size='lg' onSubmit={submit}>
      <DetailsAndAccess access={<NodeAccessFields access={access} />}>
        <CameraFields draft={draft} onChange={setDraft} labels={labels} streams={camera.streams} />
      </DetailsAndAccess>
      {error && <Alert color='red' icon={<TablerIcon name='alert-circle' size={16} />} variant='light'>{error}</Alert>}
      <DialogActions>
        <Button variant='default' onClick={onClose} disabled={busy}>Cancel</Button>
        <Button type='submit' loading={busy}>Save</Button>
      </DialogActions>
    </Dialog>
  );
}
