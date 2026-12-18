import { Dialog, DialogActions, TablerIcon } from '@ein/ui/components';
import { Box, Button, Group, Stack, Text } from '@mantine/core';
import { useEffect, useMemo, useState } from 'react';
import { PEOPLE_ROOT } from '@archive/paths';
import { execCommand } from '@ein/ui/signals';
import { shq } from '@ein/ui/lib';
import type { MediaFace } from '../hooks/useMediaDetails.ts';
import { useEscapeCloses } from '../hooks/useEscapeCloses.ts';
import type { PersonEntry } from '../../people/hooks/usePeople.ts';
import { detachFromPerson, type RematchedFace, rematchFaces } from '../../people/lib/person-detach.ts';
import { FaceCrop } from '../../people/components/FaceCrop.tsx';
import { QuickName } from '../../people/components/QuickName.tsx';

/** Where the face went. */
export type FacePersonChange =
  /** To someone already named, or to a new person under the name given. */
  | { kind: 'person' }
  /** A new unidentified person, still to be named. */
  | { kind: 'new-person'; personId: string }
  /** Wherever recognition placed it; null when it stayed unassigned. */
  | { kind: 'rematch'; person: RematchedFace['person'] }
  /** Said not to be a person: a detected face is hidden and left alone, a tag is removed. */
  | { kind: 'not-a-person'; removed: boolean };

type Props = {
  /** The face being decided; null when the dialog is closed. */
  face: MediaFace | null;
  /** People who already have a name, to pick from. */
  named: PersonEntry[];
  /** Offered before a name is typed: whoever was named last and whoever is in the album. */
  suggested?: PersonEntry[];
  onClose: () => void;
  /** After the face has moved, before the dialog closes. */
  onChanged: (change: FacePersonChange) => Promise<void> | void;
};

/**
 * Who one face in a photo is, when recognition, or a person, got it wrong.
 *
 * The lightbox's face editor opens it for the selected box, and a face with no person at all opens
 * it too. It asks as the dialog of an unidentified person does, with the same box (`QuickName`): a
 * name nobody has makes the face a new person by that name, someone already named takes the face.
 * Beside it, the rest of `person-detach`'s answers, as the person page's "Not …" offers them for
 * many faces at once: someone new to name later, recognition's choice for a detected face (which
 * has a vector), or not a person.
 */
export function FacePersonDialog({ face, named, suggested, onClose, onChanged }: Props) {
  const [busy, setBusy] = useState<'name' | 'new-person' | 'rematch' | 'not-a-person' | null>(null);
  /** The name box asks whether to make a new person, and owns Escape meanwhile. */
  const [askingNew, setAskingNew] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const facePath = face?.facePath;
  useEffect(() => setError(null), [facePath]);

  // Whoever it is now is no answer.
  const others = useMemo(() => named.filter((person) => `${PEOPLE_ROOT}/${person.id}` !== face?.personPath), [named, face?.personPath]);

  const opened = face !== null;
  useEffect(() => setAskingNew(false), [opened]);
  // Escape closes this dialog alone.
  useEscapeCloses(opened && !askingNew, onClose);

  /** One of the buttons' answers, its error shown here; the box's are its own. */
  const answer = async (kind: 'new-person' | 'rematch' | 'not-a-person') => {
    if (!face) return;
    setBusy(kind);
    setError(null);
    try {
      if (kind === 'rematch') {
        const [placed] = await rematchFaces(execCommand, [face.facePath]);
        await onChanged({ kind: 'rematch', person: placed?.person ?? null });
      } else if (kind === 'not-a-person') {
        // The same as the sidebar card's: a detection is unassigned and locked, a tag deleted.
        if (face.hasFace) await detachFromPerson(execCommand, [face.facePath], { kind: 'unassign' });
        else await execCommand(`face-remove ${shq(face.facePath)}`);
        await onChanged({ kind: 'not-a-person', removed: !face.hasFace });
      } else {
        const created = await detachFromPerson(execCommand, [face.facePath], { kind: 'new-person' });
        if (!created?.id) throw new Error('person-detach did not report the person it created');
        await onChanged({ kind: 'new-person', personId: created.id });
      }
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const toPerson = async (person: PersonEntry) => {
    if (!face) return;
    await detachFromPerson(execCommand, [face.facePath], { kind: 'person', path: `${PEOPLE_ROOT}/${person.id}` });
    await onChanged({ kind: 'person' });
  };
  const toNewName = async (name: string) => {
    if (!face) return;
    const created = await detachFromPerson(execCommand, [face.facePath], { kind: 'new-person' });
    if (!created?.path) throw new Error('person-detach did not report the person it created');
    const result = await execCommand<{ path: string }>(`person-name ${shq(created.path)} --name ${shq(name)}`);
    await onChanged({ kind: 'person' });
    return result.path;
  };

  return (
    <Dialog
      opened={opened}
      onClose={onClose}
      closeOnEscape={false}
      title='Who is this?'
      subtitle={face?.personName ? `Now marked as ${face.personName}` : 'Not marked as anyone'}
      icon='user-edit'
      pattern='person'
      size='md'
      // Above the lightbox, as its other dialogs are.
      zIndex={300}
    >
      {face && (
        <Stack gap='md'>
          <Group wrap='nowrap' align='flex-end'>
            <FaceCrop facePath={face.facePath} size={72} alt={face.personName ?? 'Face'} />
            <Box flex={1}>
              <QuickName
                form
                label='Their name'
                named={others}
                suggested={suggested}
                onConfirming={setAskingNew}
                onPick={toPerson}
                onNew={toNewName}
                onBusy={(saving) => setBusy(saving ? 'name' : null)}
                onDone={onClose}
              />
            </Box>
          </Group>
          <Group gap='xs'>
            <Button
              variant='light'
              leftSection={<TablerIcon name='user-plus' size={16} />}
              title='Nobody named yet: the face becomes a new unidentified person, to name now or later'
              loading={busy === 'new-person'}
              disabled={busy !== null && busy !== 'new-person'}
              onClick={() => void answer('new-person')}
            >
              Someone new
            </Button>
            {face.hasFace && (
              <Button
                variant='light'
                leftSection={<TablerIcon name='sparkles' size={16} />}
                title={face.personName
                  ? `Matched again against everyone except ${face.personName}: it joins whoever it looks like, or becomes a new unidentified person`
                  : 'Matched again against everyone: it joins whoever it looks like, or becomes a new unidentified person'}
                loading={busy === 'rematch'}
                disabled={busy !== null && busy !== 'rematch'}
                onClick={() => void answer('rematch')}
              >
                Let recognition decide
              </Button>
            )}
            <Button
              variant='light'
              color='orange'
              leftSection={<TablerIcon name='user-x' size={16} />}
              title={face.hasFace ? 'A hand, a statue, a pattern: the face is hidden here, and recognition leaves it alone' : 'The box is deleted from the photo'}
              loading={busy === 'not-a-person'}
              disabled={busy !== null && busy !== 'not-a-person'}
              onClick={() => void answer('not-a-person')}
            >
              {face.hasFace ? 'Not a person' : 'Remove the tag'}
            </Button>
          </Group>
          {error && <Text size='sm' c='red'>{error}</Text>}
        </Stack>
      )}
      <DialogActions>
        <Button variant='default' onClick={onClose} disabled={busy !== null}>Cancel</Button>
      </DialogActions>
    </Dialog>
  );
}
