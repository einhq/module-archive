import { DetailsAndAccess, Dialog, DialogActions, NodeAccessFields, type PositionShape, TablerIcon } from '@ein/ui/components';
import { useNodeAccess } from '@ein/ui/hooks';
import { shq } from '@ein/ui/lib';
import { execCommand, notify } from '@ein/ui/signals';
import { Alert, Button } from '@mantine/core';
import { useEffect, useState } from 'react';
import { useLabelsDraft } from '../../components/NodeLabels.tsx';
import { saveAccess } from '../../lib/save-access.ts';
import type { LocationDetail } from '../hooks/useLocationDetail.ts';
import { type Fields, fieldsOf, LocationFields, shapeProblem, TEXT_FIELDS } from './LocationFields.tsx';

type LocationEditModalProps = {
  opened: boolean;
  onClose: () => void;
  location: LocationDetail;
  /** `useLocationDetail().saveShape`: writes the shape and marks it drawn by hand, then re-reads. */
  saveShape: (shape: PositionShape) => Promise<void>;
  /** The details were written; the caller re-reads, at `path`, which is another one when the name changed. */
  onApplied: (path: string) => void;
};

/**
 * Everything written about a location, in one dialog: what it is called and where it is by
 * address, and where it is on the map.
 *
 * Save writes only what changed, and the two halves as their own writes (`location-update` and
 * `position-set`): an address and a shape disagree often enough — the address is how it was
 * written down, the shape where it actually is — that changing one must never quietly rewrite the
 * other. `location-update` comes after the rest, since the location's path follows its name. Who has
 * access to it is on a tab of its own, saved last.
 */
export function LocationEditModal({ opened, onClose, location, saveShape, onApplied }: LocationEditModalProps) {
  const saved = fieldsOf(location);
  const [fields, setFields] = useState<Fields>(saved);
  const [shape, setShape] = useState<PositionShape | null>(location.shape);
  const labels = useLabelsDraft(location.path, opened);
  const access = useNodeAccess(location.path, { enabled: opened });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!opened) return;
    setFields(fieldsOf(location));
    setShape(location.shape);
    setError(null);
  }, [opened]);

  const changed = TEXT_FIELDS.filter((field) => fields[field].trim() !== saved[field]);
  const shapeChanged = JSON.stringify(shape) !== JSON.stringify(location.shape);

  const save = async () => {
    if (busy) return;
    const problem = !fields.name.trim() ? 'a location needs a name' : shapeChanged ? shapeProblem(shape) : undefined;
    setError(problem ?? null);
    if (problem) return;
    setBusy(true);
    try {
      if (shapeChanged && shape) await saveShape(shape);
      await labels.save();
      let path = location.path;
      if (changed.length > 0) {
        const args = changed.map((field) => fields[field].trim() ? `--${field} ${shq(fields[field].trim())}` : `--clear ${field}`);
        path = (await execCommand<{ path: string }>(`location-update ${shq(location.path)} ${args.join(' ')}`)).path;
      }
      await saveAccess(access, location.path, path);
      onApplied(path);
      onClose();
      // The upkeep pipeline does the lookup, a few seconds behind this.
      if (changed.includes('address')) notify({ message: 'Saved. The new address is looked up in the background; a location set by hand is kept.' });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog opened={opened} onClose={() => !busy && onClose()} title='Edit location' subtitle={location.name} icon='pencil' pattern='location' size='xl' onSubmit={save}>
      <DetailsAndAccess access={<NodeAccessFields access={access} />}>
        <LocationFields
          fields={fields}
          onFields={setFields}
          shape={shape}
          onShape={setShape}
          saved={location.shape}
          candidates={location.shape ? undefined : location.candidates}
          labels={labels}
          addressHint='As it was written down. A changed address is looked up on the map again, unless the location was set by hand.'
        />
      </DetailsAndAccess>
      {error && <Alert color='red' icon={<TablerIcon name='alert-circle' size={16} />} variant='light'>{error}</Alert>}
      <DialogActions>
        <Button variant='default' onClick={onClose} disabled={busy}>Cancel</Button>
        <Button type='submit' loading={busy} disabled={changed.length === 0 && !shapeChanged && !labels.changed && !access.changed}>Save</Button>
      </DialogActions>
    </Dialog>
  );
}
