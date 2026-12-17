import { Button, Divider, Stack, Text } from '@mantine/core';
import { useState } from 'react';
import { TablerIcon } from '@ein/ui/components';
import { execCommand } from '@ein/ui/signals';
import type { MediaFace, MediaSpeaker } from '@archive/media/api';
import { type DetachDestination, detachFromPerson } from '../../people/lib/person-detach.ts';
import { MoveToPerson } from './MoveToPerson.tsx';

type Busy = 'move' | 'unknown' | 'unassign';

/**
 * That a named person's voice in a recording is somebody else's, said in their row's card
 * (`FaceRow`) or their chip's above the transcript (`TranscriptSpeakers`).
 *
 * The answers are a face's (`FaceDoubtForm`): who it is instead, somebody in the archive or a new
 * person under the name typed; unknown, a new unidentified person to be named later; or only that
 * it is not them, which leaves the voice without anyone and locked, so recognition does not give
 * it back. With `face`, the person's face goes along to the same person; saying only that it is
 * not them is not offered then, since a face without anyone is one that is not a person.
 */
export function WrongVoiceForm({ voices, face, name, onDone, onChanged }: {
  /** The person's voices in question: one, or every one the recording has of them. */
  voices: MediaSpeaker[];
  /** Their face, when it is wrong too. */
  face?: MediaFace;
  name: string;
  /** Once it is answered, to close the question. */
  onDone: () => void;
  /** After a voice or face moved, to read the file again. */
  onChanged: () => Promise<void> | void;
}) {
  const [busy, setBusy] = useState<Busy | null>(null);
  const [error, setError] = useState<string | null>(null);
  const paths = [...(face ? [face.facePath] : []), ...voices.map((voice) => voice.speakerPath)];

  const run = async (action: Busy, work: () => Promise<unknown>) => {
    setBusy(action);
    setError(null);
    try {
      await work();
      await onChanged();
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };
  const detach = (action: Busy, destination: DetachDestination) => void run(action, () => detachFromPerson(execCommand, paths, destination));

  return (
    // The keyboard's focus lands on the question, not on an answer that a stray Enter would give.
    <Stack gap='xs' tabIndex={-1} data-autofocus style={{ outline: 'none' }}>
      <Text size='sm' fw={500}>{face ? `Who is seen and heard, if not ${name}?` : `Whose voice is this, if not ${name}'s?`}</Text>
      {voices.length > 1 && <Text size='xs' c='dimmed'>The {voices.length} voices with their name go together. Press one above the transcript to correct it alone.</Text>}
      <MoveToPerson
        paths={paths}
        personPath={voices[0]?.personPath}
        placeholder='Who it is, or a new name'
        busy={busy === 'move'}
        disabled={busy !== null}
        onMove={(work) => void run('move', work)}
        onChanged={onChanged}
      />
      <Divider />
      <Stack gap={6}>
        <Button
          size='xs'
          variant='light'
          color='blue'
          leftSection={<TablerIcon name='user-question' size={16} />}
          loading={busy === 'unknown'}
          disabled={busy !== null}
          onClick={() => detach('unknown', { kind: 'new-person' })}
        >
          Mark as unknown
        </Button>
        {!face && (
          <Button
            size='xs'
            variant='light'
            color='orange'
            leftSection={<TablerIcon name='user-x' size={16} />}
            loading={busy === 'unassign'}
            disabled={busy !== null}
            onClick={() => detach('unassign', { kind: 'unassign' })}
          >
            Not this person
          </Button>
        )}
      </Stack>
      {error && <Text size='xs' c='red'>{error}</Text>}
    </Stack>
  );
}
