import { Alert, Button } from '@mantine/core';
import { useEffect, useState } from 'react';
import { DetailsAndAccess, Dialog, DialogActions, NodeAccessFields, TablerIcon } from '@ein/ui/components';
import { useNodeAccess } from '@ein/ui/hooks';
import { shq } from '@ein/ui/lib';
import { execCommand, notify } from '@ein/ui/signals';
import { renameAutoAlbum } from '../hooks/useAutoAlbums.ts';
import type { AlbumSetResult, AlbumSpanAnswer } from '@archive/media/api';
import { useLabelsDraft } from '../../components/NodeLabels.tsx';
import { saveAccess } from '../../lib/save-access.ts';
import type { AlbumSeries } from '../hooks/useAlbumSeries.ts';
import { type AlbumDetails, dayOf, detailCommands, type MediaDays, NO_DETAILS } from '../lib/album-details.ts';
import { AlbumFields } from './AlbumFields.tsx';

type Props = {
  opened: boolean;
  onClose: () => void;
  path: string;
  name: string;
  description?: string;
  /** The albums before and after it in a series, as they are now. */
  series?: AlbumSeries;
  /** One the organizer made: only its name, renamed the staging way (`staging rename`), which keeps it. */
  suggested?: boolean;
  /** After a save, so the page shows what was written; `path` is another one when the name changed. */
  onSaved: (path: string) => void;
};

/**
 * An album's name, description, span, labels and neighbours in a series, edited in place: `album
 * set` for each that changed (`detailCommands`), `label` for the labels. The name is
 * written after the rest, since the album's path follows it. The media's
 * days, which the span reaches out past, are read each time it opens (`album-span --dry-run`). A
 * neighbour set here links back to this album. A suggested album is in no series. Who has
 * access to it is on a tab of its own, saved last, since that may give the album to another owner.
 */
export function AlbumEditModal({ opened, onClose, path, name, description, series = {}, suggested = false, onSaved }: Props) {
  const [draftName, setDraftName] = useState(name);
  /** The details as they are stored, and as they are edited. */
  const [saved, setSaved] = useState<AlbumDetails>(NO_DETAILS);
  const [draft, setDraft] = useState<AlbumDetails>(NO_DETAILS);
  const [media, setMedia] = useState<MediaDays | undefined>(undefined);
  const labels = useLabelsDraft(path, opened);
  const access = useNodeAccess(path, { enabled: opened });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!opened) return;
    const stored: AlbumDetails = { ...NO_DETAILS, description: description ?? '', previous: series.previous, next: series.next };
    setDraftName(name);
    setSaved(stored);
    setDraft(stored);
    setError(null);
    setMedia(undefined);
    if (suggested) return;
    let cancelled = false;
    execCommand<AlbumSpanAnswer>(`album-span --dry-run ${shq(path)}`)
      .then((answer) => {
        if (cancelled) return;
        const row = answer.albums[0];
        const span = { start: dayOf(row?.timeStart), end: dayOf(row?.timeEnd) };
        setSaved((previous) => ({ ...previous, ...span }));
        setDraft((previous) => ({ ...previous, ...span }));
        setMedia({ first: dayOf(row?.mediaStart), last: dayOf(row?.mediaEnd) });
      })
      .catch((err) => !cancelled && setError(err instanceof Error ? err.message : String(err)));
    return () => {
      cancelled = true;
    };
  }, [opened, path, name, description, series.previous?.path, series.next?.path, suggested]);

  const save = async () => {
    if (busy || !draftName.trim()) return;
    setBusy(true);
    setError(null);
    try {
      if (!suggested) { for (const command of detailCommands(path, saved, draft, media ?? { first: null, last: null })) await execCommand(command); }
      await labels.save();
      const newName = draftName.trim();
      let now = path;
      if (newName !== name) {
        if (suggested) await renameAutoAlbum(path, newName);
        else now = (await execCommand<AlbumSetResult>(`album set ${shq(path)} name ${shq(newName)}`)).path;
      }
      await saveAccess(access, path, now);
      onSaved(now);
      onClose();
      notify({ message: 'Album saved', color: 'green' });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog opened={opened} onClose={() => !busy && onClose()} title='Edit album' subtitle={name} icon='pencil' pattern='album' size='lg' onSubmit={save}>
      <DetailsAndAccess access={<NodeAccessFields access={access} />}>
        <AlbumFields
          name={draftName}
          onName={setDraftName}
          labels={labels}
          details={suggested ? undefined : draft}
          onDetails={(change) => setDraft((previous) => ({ ...previous, ...change }))}
          media={media}
          self={path}
        />
      </DetailsAndAccess>
      {error && <Alert color='red' variant='light' icon={<TablerIcon name='alert-circle' size={16} />}>{error}</Alert>}
      <DialogActions>
        <Button variant='default' onClick={onClose} disabled={busy}>Cancel</Button>
        <Button type='submit' loading={busy} disabled={!draftName.trim()}>Save</Button>
      </DialogActions>
    </Dialog>
  );
}
