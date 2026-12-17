import { ActionIcon, Button, Group, Popover, SegmentedControl, Stack, Text, Tooltip } from '@mantine/core';
import { type FocusEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import { TablerIcon } from '@ein/ui/components';
import { formatClock } from '@ein/ui/lib';
import type { MediaFace, MediaSpeaker } from '@archive/media/api';
import { useEscapeCloses } from '../hooks/useEscapeCloses.ts';
import { doubtReason, FaceDoubtForm, UnknownFaceActions } from './FaceDoubt.tsx';
import { onScreen, ShowFace } from './ShowFace.tsx';
import { WrongVoiceForm } from './WrongVoice.tsx';

/** How long a row is pointed at before its card opens, so passing over the list opens none. */
const OPEN_DELAY = 300;
/** How long the card outlives the pointer, to cross the gap between the row and the card. */
const CLOSE_DELAY = 150;
const CARD_WIDTH = 300;

/** What of a person is wrong: the face they are seen with, the voice they are heard with, or the two. */
type Wrong = 'face' | 'voice' | 'both';

/**
 * A person or a face in the lightbox's sidebar, and a card about them: who they are (`glance`),
 * and what can be done with the face from the row — follow it in a video (`ShowFace`), say a named
 * person's face or voice is wrong (`FaceDoubtForm`, `WrongVoiceForm`; for somebody both seen and
 * heard the question asks which, or both), and name an unknown one or say it is not a person
 * (`UnknownFaceActions`).
 *
 * With a pointer the card opens above the row after pointing at it for a moment, or on focusing
 * it, so nothing in the row moves under the pointer. On a phone, which has nothing to point with,
 * the actions stand in the row instead, and the card opens only for the question. What is on — a
 * face followed, a face in doubt — stays in the row either way, and is turned off or answered there.
 */
export function FaceRow(
  { name, glance, videoFace, personFace, voices = [], unknown, canEdit, mobile, highlighted, asking = false, onAsk, onShowFace, followed, onPointer, onChanged, children }: {
    name: string;
    /** Who it is, at the top of the card: a larger picture and what places them. */
    glance?: ReactNode;
    /** The face as a video moment holds it, to follow. */
    videoFace?: MediaFace;
    /** A named person's face, to question. */
    personFace?: MediaFace;
    /** A named person's voices in the recording, to question. */
    voices?: MediaSpeaker[];
    /** A person nobody has named: to name, as the row's name does, and their face, to say it is not a person. */
    unknown?: { face?: MediaFace; onName: () => void };
    canEdit: boolean;
    mobile: boolean;
    /** The face's box on the picture is pointed at. */
    highlighted: boolean;
    /** The question of who the face or voice is stands open. */
    asking?: boolean;
    onAsk?: (open: boolean) => void;
    onShowFace?: (facePath: string) => void;
    /** The face being followed. */
    followed?: string | null;
    /** The row is pointed at, or no longer. */
    onPointer: (inside: boolean) => void;
    /** After the doubt or person of the face or voice changed, to read the file again. */
    onChanged: () => Promise<void>;
    children: ReactNode;
  },
) {
  const [pointed, setPointed] = useState(false);
  const [focused, setFocused] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const row = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLDivElement>(null);
  useEffect(() => () => clearTimeout(timer.current), []);
  const point = (inside: boolean) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setPointed(inside), inside ? OPEN_DELAY : CLOSE_DELAY);
  };
  // The card is the row's sibling, not inside it: going from one to the other is staying.
  const stay = () => {
    clearTimeout(timer.current);
    setPointed(true);
  };
  // Only the keyboard's focus opens the card: a button clicked keeps the focus after the pointer
  // has gone.
  const focus = (event: FocusEvent<HTMLElement>) => setFocused(event.target.matches(':focus-visible'));
  const leaves = (event: FocusEvent<HTMLElement>) => {
    const next = event.relatedTarget as Node | null;
    return !row.current?.contains(next) && !card.current?.contains(next);
  };

  const follow = onShowFace && videoFace?.atSeconds !== undefined ? videoFace : undefined;
  const following = follow !== undefined && followed === follow.facePath;
  const question = personFace?.personId && (personFace.doubt || canEdit) ? personFace : undefined;
  const doubt = question?.doubt;
  const heard = voices.length > 0;
  const asksVoice = heard && canEdit;
  const asks = question !== undefined || asksVoice;
  const [chosen, setChosen] = useState<Wrong>('face');
  const wrong: Wrong = !asksVoice ? 'face' : question ? chosen : 'voice';
  const opened = asking || (!mobile && (pointed || focused) && (glance !== undefined || follow !== undefined || heard || asks || unknown !== undefined));

  const close = () => {
    clearTimeout(timer.current);
    setPointed(false);
    setFocused(false);
    setChosen('face');
    onAsk?.(false);
  };

  // Escape closes the card while it holds the keyboard, and not the lightbox beneath.
  useEscapeCloses(asking || (opened && focused), close);

  return (
    <Popover
      opened={opened}
      onChange={(open) => !open && close()}
      // Above the row, its foot on it: what loads or changes in the card grows it upwards, and the
      // buttons at its foot stay where the pointer is going.
      position={mobile ? 'bottom-end' : 'top-start'}
      withArrow
      shadow='md'
      width={CARD_WIDTH}
      // Right after the row in the page, so its buttons follow the row on Tab; fixed, so the
      // sidebar's scrolling does not clip it.
      withinPortal={false}
      floatingStrategy='fixed'
      // The question takes the keyboard, where it says (`data-autofocus`), so Escape closes it. Not on a phone, which has no keyboard to take.
      trapFocus={asking && !mobile}
    >
      <Popover.Target>
        <Group
          ref={row}
          gap='xs'
          wrap='nowrap'
          onMouseEnter={() => {
            onPointer(true);
            point(true);
          }}
          onMouseLeave={() => {
            onPointer(false);
            point(false);
          }}
          onFocus={focus}
          onBlur={(event) => leaves(event) && setFocused(false)}
          style={{ borderRadius: 4, background: highlighted ? 'var(--mrx-surface-overlay)' : undefined }}
        >
          {children}
          {follow && (mobile || following) && <ShowFace face={follow} name={name} onShow={onShowFace} followed={followed} />}
          {asks && (mobile || doubt) && (
            <Tooltip
              label={doubt ? `Is this ${name}? ${doubtReason(doubt)}` : question ? `This is not ${name}?` : `This is not ${name}'s voice?`}
              withinPortal
              multiline
              maw={260}
              disabled={asking}
            >
              <ActionIcon
                size='sm'
                variant={doubt ? 'light' : 'subtle'}
                color={doubt ? 'orange' : 'gray'}
                aria-label={doubt ? `Is this ${name}?` : question ? `This is not ${name}` : `This is not ${name}'s voice`}
                onClick={() => onAsk?.(!asking)}
              >
                <TablerIcon name='help-circle' size={16} />
              </ActionIcon>
            </Tooltip>
          )}
        </Group>
      </Popover.Target>
      <Popover.Dropdown
        ref={card}
        p='xs'
        onMouseEnter={stay}
        onMouseLeave={() => point(false)}
        onFocus={focus}
        onBlur={(event) => leaves(event) && setFocused(false)}
      >
        <Stack gap='xs'>
          {/* Not on a phone, whose sheet has no room above or below the row for it and the question. */}
          {!mobile && glance}
          {asking && asks
            ? (
              <>
                {question && asksVoice && (
                  <SegmentedControl
                    size='xs'
                    fullWidth
                    aria-label='What is wrong'
                    value={wrong}
                    onChange={(value) => setChosen(value as Wrong)}
                    data={[{ value: 'face', label: 'Face' }, { value: 'voice', label: 'Voice' }, { value: 'both', label: 'Both' }]}
                  />
                )}
                {question && wrong === 'face'
                  ? <FaceDoubtForm face={question} name={name} canEdit={canEdit} onDone={close} onChanged={onChanged} />
                  : <WrongVoiceForm key={wrong} voices={voices} face={wrong === 'both' ? question : undefined} name={name} onDone={close} onChanged={onChanged} />}
              </>
            )
            : (
              <Stack gap={2}>
                {follow?.appearances && follow.appearances.length > 0 && <Text size='xs' c='dimmed' px='xs'>On screen {onScreen(follow.appearances)}</Text>}
                {heard && <Text size='xs' c='dimmed' px='xs'>Heard for {formatClock(voices.reduce((sum, voice) => sum + voice.talkSeconds, 0))}</Text>}
                {follow && (
                  <Button
                    size='xs'
                    variant='subtle'
                    color={following ? 'marine' : 'gray'}
                    justify='flex-start'
                    leftSection={<TablerIcon name='user-square-rounded' size={16} />}
                    onClick={() => onShowFace?.(follow.facePath)}
                  >
                    {following ? 'Stop following' : `Show at ${formatClock(follow.atSeconds ?? 0)}`}
                  </Button>
                )}
                {asks && (
                  <Button
                    size='xs'
                    variant='subtle'
                    color={doubt ? 'orange' : 'gray'}
                    justify='flex-start'
                    leftSection={<TablerIcon name='help-circle' size={16} />}
                    onClick={() => onAsk?.(true)}
                  >
                    {doubt ? 'Is this them?' : question ? 'This is wrong' : 'This voice is wrong'}
                  </Button>
                )}
                {unknown && <UnknownFaceActions face={unknown.face} canEdit={canEdit} onName={unknown.onName} onDone={close} onChanged={onChanged} />}
              </Stack>
            )}
        </Stack>
      </Popover.Dropdown>
    </Popover>
  );
}
