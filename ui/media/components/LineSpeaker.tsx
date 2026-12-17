import { TablerIcon } from '@ein/ui/components';
import { matchesText } from '@ein/ui/lib';
import { Badge, Box, Combobox, Group, Text, useCombobox } from '@mantine/core';
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import type { MediaSpeaker } from '@archive/media/api';
import { PEOPLE_ROOT } from '@archive/paths';
import { personOptions } from '../../components/EntityPicker.tsx';
import { PersonOption } from '../../people/components/PersonOption.tsx';
import type { PersonEntry } from '../../people/hooks/usePeople.ts';
import { type LineSpeaker, type SpeakerChoice, speakerChoices } from '../lib/line-speakers.ts';
import { NO_SPEAKER, speakerColor, speakerLabel } from '../lib/vtt.ts';

const GROUPS: { group: SpeakerChoice['group']; label: string }[] = [
  { group: 'voices', label: 'In this recording' },
  { group: 'people', label: 'People' },
  { group: 'new', label: 'Someone new' },
];

type LineSpeakerPickerProps = {
  lineId: number;
  /** Who says the line now; undefined for nobody. */
  speaker?: MediaSpeaker;
  /** What a person said of it, which can be taken back; undefined while it is left to what was heard. */
  said?: LineSpeaker;
  /** The line was said by someone, and is left to what was heard again once saved. */
  undecided: boolean;
  /** The recording's voices, and those the draft adds. */
  voices: MediaSpeaker[];
  added: MediaSpeaker[];
  people: PersonEntry[];
  opened: boolean;
  onToggle: (lineId: number) => void;
  /** Closed; `refocus` when by a key or a choice rather than by a click elsewhere. */
  onClose: (lineId: number, refocus: boolean) => void;
  onPick: (lineId: number, said: LineSpeaker | undefined) => void;
};

/**
 * Who says a line of the subtitle editor: a badge that opens the recording's voices and everyone
 * named, to be narrowed by typing, where a name nobody has is someone new. Nobody, and whoever was
 * heard, are always the last of the list.
 */
export const LineSpeakerPicker = memo(function LineSpeakerPicker(props: LineSpeakerPickerProps) {
  const { lineId, speaker, said, undecided, voices, added, people, opened, onToggle, onClose, onPick } = props;
  const label = undecided ? 'As heard' : speaker ? speakerLabel(speaker) : NO_SPEAKER;
  const combobox = useCombobox({ opened, onDropdownClose: () => onClose(lineId, false) });

  return (
    <Combobox
      store={combobox}
      width={280}
      position='bottom-start'
      zIndex={400}
      withinPortal
      onOptionSubmit={(value) => {
        onPick(lineId, value === AS_HEARD ? undefined : JSON.parse(value) as LineSpeaker);
        onClose(lineId, true);
      }}
    >
      <Combobox.Target targetType='button' withKeyboardNavigation={false}>
        <Badge
          component='button'
          type='button'
          size='sm'
          tt='none'
          fw={500}
          variant={speaker && !undecided ? 'light' : 'default'}
          color={speakerColor(speaker?.speaker)}
          c={speaker && !undecided ? undefined : 'dimmed'}
          aria-label={`Who says the line: ${label}`}
          rightSection={<TablerIcon name='chevron-down' size={10} />}
          style={{ cursor: 'pointer', flexShrink: 1, minWidth: 0 }}
          // The focus would select the line at once, and on a narrow screen move it from under the click.
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => onToggle(lineId)}
        >
          {!speaker && !undecided && !said ? 'Add speaker' : label}
        </Badge>
      </Combobox.Target>
      <Combobox.Dropdown>
        {opened && (
          <Choices
            voices={voices}
            added={added}
            people={people}
            decided={said !== undefined}
            nobody={!speaker && !undecided}
            store={combobox}
          />
        )}
      </Combobox.Dropdown>
    </Combobox>
  );
});

/** The option that takes back what a person said. */
const AS_HEARD = 'as-heard';

type ChoicesProps = {
  voices: MediaSpeaker[];
  added: MediaSpeaker[];
  people: PersonEntry[];
  /** A person said who says the line. */
  decided: boolean;
  /** Nobody says the line now. */
  nobody: boolean;
  store: ReturnType<typeof useCombobox>;
};

function Choices({ voices, added, people, decided, nobody, store }: ChoicesProps) {
  const [typed, setTyped] = useState('');
  const named = useMemo(() => {
    const names = new Map(people.map((person) => [`${PEOPLE_ROOT}/${person.id}`, person.name]));
    return personOptions(people).map((option) => ({ path: option.value, label: option.label, name: names.get(option.value) ?? option.label }));
  }, [people]);
  const choices = useMemo(() => speakerChoices(typed, voices, added, named, matchesText), [typed, voices, added, named]);
  const searchRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => searchRef.current?.focus({ preventScroll: true }), []);
  // What Enter takes is the first that matches, once something is typed.
  useEffect(() => {
    if (typed) store.selectFirstOption();
    else store.resetSelectedOption();
  }, [typed, choices]);

  return (
    <Box
      // How the editor, whose keys work in here too, tells that Escape is this list's.
      data-line-speaker
    >
      <Combobox.Search
        ref={searchRef}
        value={typed}
        onChange={(event) => setTyped(event.currentTarget.value)}
        placeholder='Who says it? Type a name'
        aria-label='Who says the line'
      />
      <Combobox.Options mah={260} style={{ overflowY: 'auto' }}>
        {GROUPS.map(({ group, label }) => {
          const within = choices.filter((choice) => choice.group === group);
          return within.length > 0 && (
            <Combobox.Group key={group} label={label}>
              {within.map(({ said, label, speaker }) => (
                <Combobox.Option key={JSON.stringify(said)} value={JSON.stringify(said)}>
                  {speaker
                    ? (
                      <Group gap='sm' wrap='nowrap'>
                        <Box w={10} h={10} style={{ borderRadius: '50%', flexShrink: 0, background: `var(--mantine-color-${speakerColor(speaker.speaker)}-5)` }} />
                        <Text size='sm' truncate>{label}</Text>
                      </Group>
                    )
                    : said.kind === 'person'
                    ? <PersonOption path={said.path} name={label} />
                    : (
                      <Group gap='sm' wrap='nowrap'>
                        <TablerIcon name='user-plus' size={16} />
                        <Text size='sm' truncate>{label}</Text>
                      </Group>
                    )}
                </Combobox.Option>
              ))}
            </Combobox.Group>
          );
        })}
      </Combobox.Options>
      {(!nobody || decided) && (
        <Combobox.Footer p={0}>
          {!nobody && (
            <Combobox.Option value={JSON.stringify({ kind: 'none' })}>
              <Group gap='sm' wrap='nowrap'>
                <TablerIcon name='user-off' size={16} />
                <Text size='sm'>{NO_SPEAKER}</Text>
              </Group>
            </Combobox.Option>
          )}
          {decided && (
            <Combobox.Option value={AS_HEARD}>
              <Group gap='sm' wrap='nowrap'>
                <TablerIcon name='ear' size={16} />
                <Text size='sm'>As heard</Text>
              </Group>
            </Combobox.Option>
          )}
        </Combobox.Footer>
      )}
    </Box>
  );
}
