import { DetailsAndAccess, Dialog, DialogActions, NodeAccessFields, TablerIcon } from '@ein/ui/components';
import { useNodeAccess } from '@ein/ui/hooks';
import { execCommand } from '@ein/ui/signals';
import { Alert, Button } from '@mantine/core';
import { useEffect, useState } from 'react';
import { useLabelsDraft } from '../../components/NodeLabels.tsx';
import { saveAccess } from '../../lib/save-access.ts';
import type { PersonInfo } from '../hooks/usePeople.ts';
import { PersonFields } from './PersonFields.tsx';
import { draftFor, personUpdateCommand } from '../lib/person-draft.ts';

type PersonEditModalProps = {
  opened: boolean;
  onClose: () => void;
  person: PersonInfo;
  /** Re-read the header and every derived fact after saving; `path` is another one when the name changed. */
  onApplied: (path: string) => void;
};

/**
 * The editable facts carried directly by a person node, in a dialog, and who has access to them on a
 * tab of its own.
 *
 * The facts are written in one `person-update`. That makes clearing optional
 * fields explicit and keeps the contact list an actual JSON array, rather than a
 * string that merely looks like one. The labels are written with `label`,
 * before the facts, since the person's path follows their name, and the access last.
 */
export function PersonEditModal({ opened, onClose, person, onApplied }: PersonEditModalProps) {
  const [draft, setDraft] = useState(() => draftFor(person));
  const labels = useLabelsDraft(person.path, opened);
  const access = useNodeAccess(person.path, { enabled: opened });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!opened) return;
    setDraft(draftFor(person));
    setError(null);
  }, [opened, person]);

  const save = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await labels.save();
      const { path } = await execCommand<{ path: string }>(personUpdateCommand(person.path, draft));
      await saveAccess(access, person.path, path);
      onApplied(path);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog opened={opened} onClose={() => !busy && onClose()} title='Edit person' subtitle={person.name} icon='pencil' pattern='person' size='lg' onSubmit={save}>
      <DetailsAndAccess access={<NodeAccessFields access={access} />}>
        <PersonFields draft={draft} onChange={setDraft} labels={labels} hint='Leave an optional field empty to remove it.' />
      </DetailsAndAccess>
      {error && <Alert color='red' icon={<TablerIcon name='alert-circle' size={16} />} variant='light'>{error}</Alert>}
      <DialogActions>
        <Button variant='default' onClick={onClose} disabled={busy}>Cancel</Button>
        <Button type='submit' loading={busy}>Save</Button>
      </DialogActions>
    </Dialog>
  );
}
