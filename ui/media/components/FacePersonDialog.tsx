import { CoverAvatar, Dialog, DialogActions, TablerIcon } from '@ein/ui/components';
import { Box, Button, Divider, Group, ScrollArea, SegmentedControl, Stack, Text, UnstyledButton } from '@mantine/core';
import { useEffect, useMemo, useState } from 'react';
import { PEOPLE_ROOT } from '@archive/paths';
import { execCommand, notify } from '@ein/ui/signals';
import { shq } from '@ein/ui/lib';
import type { MediaFace } from '../hooks/useMediaDetails.ts';
import { useEscapeCloses } from '../hooks/useEscapeCloses.ts';
import type { PersonEntry } from '../../people/hooks/usePeople.ts';
import { useUnknownPerson } from '../../people/hooks/useUnknownPeople.ts';
import { noticeBeforeBirth } from '../../people/lib/before-birth.ts';
import { detachFromPerson, type RematchedFace, rematchFaces } from '../../people/lib/person-detach.ts';
import { FaceCrop } from '../../people/components/FaceCrop.tsx';
import { QuickName, usePersonLines } from '../../people/components/QuickName.tsx';
import { rememberPerson } from '../../people/lib/recent-people.ts';

/** Where the face went. */
export type FacePersonChange =
  /** To someone already named, or to a new person under the name given; for the whole person, when `all`. */
  | { kind: 'person'; all?: boolean }
  /** A new unidentified person, still to be named. */
  | { kind: 'new-person'; personId: string }
  /** Wherever recognition placed it; null when it stayed unassigned. */
  | { kind: 'rematch'; person: RematchedFace['person'] }
  /** Said not to be a person: a detected face is hidden and left alone, a tag is removed; `all`, the whole person. */
  | { kind: 'not-a-person'; removed: boolean; all?: boolean };

/** What the dialog's answers apply to: the face alone, or the unidentified person it is one face of. */
export type FaceScope = 'face' | 'person';

type Props = {
  /** The face being decided; null when the dialog is closed. */
  face: MediaFace | null;
  /** What the answers apply to as the dialog opens, when the face is one of an unidentified person's many. */
  scope: FaceScope;
  /** People who already have a name, to pick from. */
  named: PersonEntry[];
  /** Shown as faces below the name box: whoever was named last and whoever is in the album. */
  suggested?: PersonEntry[];
  /** The face's box was just drawn: closed without an answer, the dialog takes it back (`onCancel`). */
  drawn?: boolean;
  onClose: () => void;
  /** Closed without an answer: Cancel, ×, Escape or a click outside. */
  onCancel: () => void;
  /** After the face, or its person, has moved, before the dialog closes. */
  onChanged: (change: FacePersonChange) => Promise<void> | void;
  /** The whole unidentified person: name them, fold them into someone, or say they are not a person. */
  onNamePerson: (path: string, name: string) => Promise<string>;
  /** Resolves to false when nothing moved, which it has said why. */
  onMergePerson: (srcPath: string, dstPath: string) => Promise<boolean>;
  onDiscardPerson: (path: string) => Promise<void>;
  /** Opens the review of every face and recording of the unidentified person. */
  onReview: (personId: string) => void;
};

/** A suggested person's picture. */
const TILE_SIZE = 64;

/**
 * Who a face in the viewer is: the one dialog for it, whether its name, its row in the sidebar or
 * the face editor opens it.
 *
 * One box (`QuickName`) answers: a name nobody has makes a new person by that name, someone already
 * named takes it. When the face is one of an unidentified person's several, the answers apply to
 * all of their faces or to this one alone, as the switch above the box says: all, as the person's
 * name opens it; this face, as the face editor does, which is there to correct one box. Below the
 * box, the people the viewer guesses at, as faces: a click on one saves at once. Beside it, the rest of
 * `person-detach`'s answers for one face — someone new to name later, recognition's choice for a
 * detected face (which has a vector), or not a person — or, for the whole person, not a person and
 * the review of every face and recording they hold.
 *
 * A box just drawn (`drawn`) goes again when the dialog is cancelled, so "Someone new" is what keeps
 * it unnamed: it already has an unidentified person of its own.
 */
export function FacePersonDialog(
  { face, scope: openScope, named, suggested = [], drawn = false, onClose, onCancel, onChanged, onNamePerson, onMergePerson, onDiscardPerson, onReview }: Props,
) {
  const [busy, setBusy] = useState<'name' | 'new-person' | 'rematch' | 'not-a-person' | null>(null);
  /** The name box asks whether to make a new person, and owns Escape meanwhile. */
  const [askingNew, setAskingNew] = useState(false);
  /** Whether the whole person is not a person, asked first. */
  const [discarding, setDiscarding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** The suggested person being saved, by id. */
  const [picked, setPicked] = useState<string | null>(null);

  const facePath = face?.facePath;
  const unknownId = face?.unnamed ? face.personId : undefined;
  const { person: unknown } = useUnknownPerson(unknownId);
  // The person's count, once read, for a person of one face has nothing to choose between.
  const faceCount = unknown?.id === unknownId ? unknown?.faceCount ?? 0 : 0;
  const choosesScope = Boolean(unknownId) && faceCount > 1;
  const [scope, setScope] = useState<FaceScope>(openScope);
  // A person of one face is the face: naming the person is naming it, and keeps no empty person
  // behind, while the face's other answers stay the face's.
  const all = Boolean(unknownId) && (scope === 'person' || faceCount === 1);
  /** The buttons answer for the whole person: one of several faces, or still being counted. */
  const allButtons = Boolean(unknownId) && scope === 'person' && faceCount !== 1;
  const voiceCount = unknown?.id === unknownId ? unknown?.voiceCount ?? 0 : 0;
  useEffect(() => {
    setError(null);
    setScope(openScope);
  }, [facePath, openScope]);

  // Whoever it is now is no answer.
  const others = useMemo(() => named.filter((person) => `${PEOPLE_ROOT}/${person.id}` !== face?.personPath), [named, face?.personPath]);
  const lines = usePersonLines(others);
  const lineOf = useMemo(() => new Map([...lines].map(([line, person]) => [person.id, line])), [lines]);
  const tiles = useMemo(() => suggested.filter((person) => lineOf.has(person.id)), [suggested, lineOf]);

  const opened = face !== null;
  useEffect(() => {
    setAskingNew(false);
    setDiscarding(false);
  }, [opened]);
  // An answer being saved is not taken back half way.
  const cancel = () => {
    if (busy === null) onCancel();
  };
  // Escape closes this dialog alone; the question over it closes first.
  useEscapeCloses(opened && !askingNew && !discarding, cancel);
  useEscapeCloses(discarding, () => setDiscarding(false));

  /** One of the buttons' answers, its error shown here; the box's are its own. */
  const answer = async (kind: 'new-person' | 'rematch' | 'not-a-person') => {
    if (!face) return;
    setBusy(kind);
    setError(null);
    try {
      if (kind === 'not-a-person' && allButtons && face.personPath) {
        await onDiscardPerson(face.personPath);
        notify({ message: `${face.personName ?? 'The person'} is not a person: removed`, color: 'green' });
        await onChanged({ kind: 'not-a-person', removed: false, all: true });
      } else if (kind === 'rematch') {
        const [placed] = await rematchFaces(execCommand, [face.facePath]);
        await onChanged({ kind: 'rematch', person: placed?.person ?? null });
      } else if (kind === 'not-a-person') {
        // The same as the sidebar card's: a detection is unassigned and locked, a tag deleted.
        if (face.hasFace) await detachFromPerson(execCommand, [face.facePath], { kind: 'unassign' });
        else await execCommand(`face-remove ${shq(face.facePath)}`);
        await onChanged({ kind: 'not-a-person', removed: !face.hasFace });
      } else if (drawn && face.personId) {
        await onChanged({ kind: 'new-person', personId: face.personId });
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
      setDiscarding(false);
    }
  };

  /** Give the face, or its whole person, to someone already named; false when nothing moved. */
  const toPerson = async (person: PersonEntry): Promise<boolean> => {
    if (!face) return false;
    const to = `${PEOPLE_ROOT}/${person.id}`;
    let moved: boolean;
    if (all && face.personPath) {
      moved = await onMergePerson(face.personPath, to);
    } else {
      const landed = await detachFromPerson(execCommand, [face.facePath], { kind: 'person', path: to });
      moved = !landed?.beforeBirth?.length;
      if (landed) noticeBeforeBirth(execCommand, landed, { path: to, name: person.name }, () => void onChanged({ kind: 'person' }));
    }
    await onChanged({ kind: 'person', all });
    return moved;
  };
  const toNewName = async (name: string) => {
    if (!face) return;
    if (all && face.personPath) {
      const path = await onNamePerson(face.personPath, name);
      await onChanged({ kind: 'person', all: true });
      return path;
    }
    const created = await detachFromPerson(execCommand, [face.facePath], { kind: 'new-person' });
    if (!created?.path) throw new Error('person-detach did not report the person it created');
    const result = await execCommand<{ path: string }>(`person-name ${shq(created.path)} --name ${shq(name)}`);
    await onChanged({ kind: 'person' });
    return result.path;
  };

  /** A suggested face is the answer: saved at once, its error shown here. */
  const pick = async (person: PersonEntry) => {
    setBusy('name');
    setPicked(person.id);
    setError(null);
    try {
      if (await toPerson(person)) {
        rememberPerson(person.id);
        notify({ message: `Added to ${person.name}`, color: 'green' });
      }
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
      setPicked(null);
    }
  };

  const subtitle = !face
    ? undefined
    : face.unnamed
    ? `${face.personName ?? 'Unidentified'}${faceCount > 1 ? ` · ${faceCount} faces` : ''}`
    : face.personName
    ? `Now marked as ${face.personName}`
    : 'Not marked as anyone';

  return (
    <Dialog
      opened={opened}
      onClose={cancel}
      closeOnEscape={false}
      title='Who is this?'
      subtitle={subtitle}
      icon='user-edit'
      pattern='person'
      size='lg'
      // Above the lightbox, as its other dialogs are.
      zIndex={300}
    >
      {face && (
        <Stack gap='md'>
          {choosesScope && (
            <SegmentedControl
              value={scope}
              onChange={(next) => setScope(next as FaceScope)}
              disabled={busy !== null}
              data={[
                { value: 'person', label: `All ${faceCount} faces of ${face.personName ?? 'this person'}` },
                { value: 'face', label: 'This face only' },
              ]}
            />
          )}
          <Group wrap='nowrap' align='flex-end'>
            <FaceCrop facePath={face.facePath} version={face.cropVersion} size={72} alt={face.personName ?? 'Face'} />
            <Box flex={1}>
              <QuickName
                form
                label={all && faceCount > 1 ? 'Their name, for every face' : 'Their name'}
                named={others}
                onConfirming={setAskingNew}
                onPick={toPerson}
                onNew={toNewName}
                onBusy={(saving) => setBusy(saving ? 'name' : null)}
                onDone={onClose}
              />
            </Box>
          </Group>
          {tiles.length > 0 && (
            <>
              <Divider label='Named lately, or in this album' labelPosition='left' />
              <ScrollArea.Autosize mah={TILE_SIZE * 3 + 90} type='auto' offsetScrollbars>
                {/* Room for a tile's outline and focus ring, which the scroll area clips at its edge. */}
                <Group gap='sm' align='flex-start' p={6}>
                  {tiles.map((person) => {
                    const saving = picked === person.id;
                    return (
                      <UnstyledButton
                        key={person.id}
                        onClick={() => void pick(person)}
                        disabled={busy !== null}
                        title={lineOf.get(person.id)}
                        aria-busy={saving}
                        w={TILE_SIZE + 16}
                        p={4}
                        style={{
                          borderRadius: 'var(--mantine-radius-md)',
                          outline: saving ? '2px solid var(--mantine-primary-color-filled)' : undefined,
                          background: saving ? 'var(--mantine-primary-color-light)' : undefined,
                        }}
                      >
                        <Stack gap={4} align='center'>
                          <CoverAvatar
                            path={`${PEOPLE_ROOT}/${person.id}`}
                            size={TILE_SIZE}
                            color='grape'
                            alt=''
                            fallback={<TablerIcon name='user' size={28} />}
                          />
                          <Text size='xs' ta='center' lineClamp={2} style={{ wordBreak: 'break-word' }}>{person.name}</Text>
                        </Stack>
                      </UnstyledButton>
                    );
                  })}
                </Group>
              </ScrollArea.Autosize>
            </>
          )}
          <Divider />
          <Group gap='xs'>
            {(!all || drawn) && (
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
            )}
            {!allButtons && face.hasFace && (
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
            {!drawn && (
              <Button
                variant='light'
                color='orange'
                leftSection={<TablerIcon name='user-x' size={16} />}
                title={allButtons
                  ? 'Every face and recording of theirs loses its identity, and the person is removed'
                  : face.hasFace
                  ? 'A hand, a statue, a pattern: the face is hidden here, and recognition leaves it alone'
                  : 'The box is deleted from the photo'}
                loading={busy === 'not-a-person'}
                disabled={busy !== null && busy !== 'not-a-person'}
                onClick={() => allButtons ? setDiscarding(true) : void answer('not-a-person')}
              >
                {allButtons || face.hasFace ? 'Not a person' : 'Remove the tag'}
              </Button>
            )}
          </Group>
          {error && <Text size='sm' c='red'>{error}</Text>}
        </Stack>
      )}
      <DialogActions>
        {unknownId && (faceCount > 1 || voiceCount > 0) && (
          <Button
            variant='subtle'
            mr='auto'
            leftSection={<TablerIcon name='layout-grid' size={16} />}
            disabled={busy !== null}
            title='Every face and recording of theirs, to split off the ones that are someone else'
            onClick={() => {
              onClose();
              onReview(unknownId);
            }}
          >
            {faceCount > 1 ? `See all ${faceCount} faces` : 'See all of them'}
          </Button>
        )}
        <Button variant='default' title={drawn ? 'The box is removed again' : undefined} onClick={cancel} disabled={busy !== null}>Cancel</Button>
      </DialogActions>
      <Dialog
        opened={discarding}
        onClose={() => setDiscarding(false)}
        closeOnEscape={false}
        title='Not a person?'
        icon='user-x'
        pattern='person'
        size='md'
        floating
        zIndex={400}
      >
        <Text size='sm'>
          {faceCount > 1 ? `All ${faceCount} faces` : 'The face'} of{' '}
          <b>{face?.personName}</b>, and any recordings they are heard in, lose their identity and are locked, so recognition leaves them alone from now on.{' '}
          <b>{face?.personName}</b> is removed. The photos and recordings themselves are untouched.
        </Text>
        <DialogActions>
          <Button variant='default' onClick={() => setDiscarding(false)}>Cancel</Button>
          <Button color='orange' data-autofocus loading={busy === 'not-a-person'} onClick={() => void answer('not-a-person')}>Not a person</Button>
        </DialogActions>
      </Dialog>
    </Dialog>
  );
}
