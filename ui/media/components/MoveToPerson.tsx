import { Button, type ComboboxItem, Group } from '@mantine/core';
import { useMemo, useState } from 'react';
import { execCommand, noteOutsideEdit } from '@ein/ui/signals';
import { shq } from '@ein/ui/lib';
import { PEOPLE_ROOT } from '@archive/paths';
import { usePeople } from '../../people/hooks/usePeople.ts';
import { detachFromPerson } from '../../people/lib/person-detach.ts';
import { noticeBeforeBirth } from '../../people/lib/before-birth.ts';
import { EntityPicker, personOptions } from '../../components/EntityPicker.tsx';

/** The picker's value for a person still to be made, followed by their name. */
const NEW_PERSON = 'new:';

/**
 * Who a face or a voice in the lightbox is instead, and the button that moves it there
 * (`person-detach`): somebody already in the archive, or a new person under the name typed.
 */
export function MoveToPerson({ paths, personPath, placeholder, busy, disabled, onMove, onChanged }: {
  /** The face and voice nodes to move, together. */
  paths: string[];
  /** The person they are on now, who is not offered. */
  personPath?: string;
  placeholder: string;
  busy: boolean;
  disabled: boolean;
  /** Runs the move, showing it as busy and its error. */
  onMove: (work: () => Promise<void>) => void;
  /** After a face that had stayed behind moved as well, to read the file again. */
  onChanged: () => Promise<void> | void;
}) {
  const [target, setTarget] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const { people } = usePeople(PEOPLE_ROOT, true);

  // The name typed becomes an option of its own unless somebody is called exactly that. Once
  // picked, the search shows the option's label, so the name is read from the value instead.
  const newName = target?.startsWith(NEW_PERSON) ? target.slice(NEW_PERSON.length) : search.trim();
  const options = useMemo((): ComboboxItem[] => {
    const known = personOptions(people, personPath);
    if (!newName || known.some((option) => option.label.toLowerCase() === newName.toLowerCase())) return known;
    return [{ value: `${NEW_PERSON}${newName}`, label: `New person: ${newName}` }, ...known];
  }, [people, personPath, newName]);

  const move = async () => {
    if (!target) return;
    if (!target.startsWith(NEW_PERSON)) {
      const landed = await detachFromPerson(execCommand, paths, { kind: 'person', path: target });
      if (landed) noticeBeforeBirth(execCommand, landed, landed, () => void onChanged());
      return;
    }
    const created = await detachFromPerson(execCommand, paths, { kind: 'new-person' });
    if (!created?.path) throw new Error('person-detach did not report the person it created');
    await execCommand(`person-name ${shq(created.path)} --name ${shq(target.slice(NEW_PERSON.length))}`);
    noteOutsideEdit();
  };

  return (
    <Group gap='xs' wrap='nowrap' align='flex-end'>
      <EntityPicker
        kind='person'
        size='xs'
        style={{ flex: 1 }}
        placeholder={placeholder}
        value={target}
        onChange={setTarget}
        searchValue={search}
        onSearchChange={(value) => {
          setSearch(value);
          // Typing over a new person's label starts a new name.
          if (target?.startsWith(NEW_PERSON) && value !== `New person: ${target.slice(NEW_PERSON.length)}`) setTarget(null);
        }}
        data={options}
        nothingFoundMessage='Type a name to add someone new'
        // Inside the popover, so a click in the list is not a click outside it.
        comboboxProps={{ withinPortal: false }}
      />
      <Button size='xs' loading={busy} disabled={!target || disabled} onClick={() => onMove(move)}>Move</Button>
    </Group>
  );
}
