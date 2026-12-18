import { Autocomplete, Button, Group, Loader, type OptionsFilter } from '@mantine/core';
import { type KeyboardEvent, useMemo, useState } from 'react';
import { PEOPLE_ROOT } from '@archive/paths';
import { byNameMatch, namesHaveWords, nameWords } from '@archive/people/name-match';
import { notify } from '@ein/ui/signals';
import type { PersonEntry } from '../hooks/usePeople.ts';
import { personLabel } from '../../components/EntityPicker.tsx';
import { PersonOption } from './PersonOption.tsx';

type Props = {
  /** Everyone already named, offered as the box fills. */
  named: PersonEntry[];
  /** Someone already named: picked from the list, or their name typed out. */
  onPick: (person: PersonEntry) => Promise<void>;
  /** A name nobody has yet. */
  onNew: (name: string) => Promise<void>;
  /** Told once a person has been picked or a name given. */
  onDone?: () => void;
  /** Told when saving starts and when it ends, done or failed. */
  onBusy?: (busy: boolean) => void;
  /**
   * A dialog's form rather than a card's box: a label, the keyboard on open, and a button beside it
   * saying what Enter does — name, or add to someone already named.
   */
  form?: boolean;
  /** The form's label. */
  label?: string;
};

/**
 * "Who is this?", for an unidentified person or for one face: Enter gives a new name, or, when the
 * name is someone already named, picks them, as picking someone from the list does at once. What
 * either does is the caller's: name the person or fold them into someone, or move the face. The list
 * shows each person's full name beside the one they go by, and their picture. On a card it is the
 * box alone, and a click in it stays in it, so it does not open the card.
 */
export function QuickName({ named, onPick, onNew, onDone, onBusy, form = false, label = 'Who is this?' }: Props) {
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  /** Each person by the line the list shows them as, kept apart when two would read the same. */
  const byLabel = useMemo(() => {
    const map = new Map<string, PersonEntry>();
    for (const person of named) {
      const base = personLabel(person);
      let line = base;
      for (let n = 2; map.has(line); n++) line = `${base} · ${n}`;
      map.set(line, person);
    }
    return map;
  }, [named]);
  const lines = useMemo(() => [...byLabel.keys()], [byLabel]);
  /**
   * As the finder matches people: every typed word in one of a person's names, so "Anna Andersson"
   * offers "Anna B Andersson" — the best match first, so the name typed out is not cut off below
   * everyone sharing a surname.
   */
  const filter: OptionsFilter = ({ options, search, limit }) => {
    const words = nameWords(search);
    const namesOf = (option: (typeof options)[number]) => {
      const person = 'value' in option ? byLabel.get(option.value) : undefined;
      return person ? [person.name, person.fullname, person.birthname] : [];
    };
    return byNameMatch(options.filter((option) => namesHaveWords(words, namesOf(option))), search, namesOf).slice(0, limit);
  };
  /** Whoever `typed` names: the line of the list it is, or the name they go by. */
  const personFor = (typed: string) => {
    const lower = typed.toLocaleLowerCase();
    return byLabel.get(typed) ?? named.find((person) => person.name.toLocaleLowerCase() === lower);
  };
  const name = value.trim();
  const existing = useMemo(() => name ? personFor(name) : undefined, [byLabel, named, name]);

  const submit = async (typed = name) => {
    if (!typed || busy) return;
    const match = personFor(typed);
    setBusy(true);
    onBusy?.(true);
    try {
      if (match) {
        await onPick(match);
        notify({ message: `Added to ${match.name}`, color: 'green' });
      } else {
        await onNew(typed);
        notify({ message: `Named ${typed}`, color: 'green' });
      }
      setValue('');
      onDone?.();
    } catch (err) {
      notify({ message: err instanceof Error ? err.message : String(err), color: 'red' });
    } finally {
      setBusy(false);
      onBusy?.(false);
    }
  };

  const box = (
    <Autocomplete
      size={form ? 'sm' : 'xs'}
      label={form ? label : undefined}
      placeholder={form ? 'A new name, or someone you already have' : 'Who is this?'}
      value={value}
      onChange={setValue}
      // Nothing until something is typed: the dialog's box has the keyboard as it opens, and a list
      // of eight unrelated names dropped over the faces and recordings would hide what it is for.
      data={name ? lines : []}
      limit={8}
      filter={filter}
      renderOption={({ option }) => {
        const person = byLabel.get(option.value);
        return person ? <PersonOption path={`${PEOPLE_ROOT}/${person.id}`} name={option.value} /> : option.value;
      }}
      disabled={busy}
      // The form's button spins instead.
      rightSection={busy && !form ? <Loader size={14} /> : undefined}
      data-autofocus={form || undefined}
      // Above a dialog over the lightbox, as the dialog is.
      comboboxProps={{ zIndex: 400 }}
      // On the wrapper, so it runs after the box's own Enter: when that picked a highlighted person
      // it has already been submitted, and the typed text is not.
      wrapperProps={{
        onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => {
          if (event.key !== 'Enter' || event.defaultPrevented) return;
          event.preventDefault();
          void submit();
        },
      }}
      onOptionSubmit={(option) => {
        setValue(option);
        void submit(option);
      }}
      onClick={(event) => event.stopPropagation()}
      onPointerDown={(event) => event.stopPropagation()}
      aria-label='Name this person'
      w='100%'
    />
  );
  if (!form) return box;

  return (
    <Group align='flex-end' gap='xs' wrap='nowrap'>
      {box}
      <Button onClick={() => submit()} loading={busy} disabled={!name} style={{ flexShrink: 0 }}>
        {existing ? `Add to ${existing.name}` : 'Name'}
      </Button>
    </Group>
  );
}
