import { Autocomplete, Button, Group, Loader, Text } from '@mantine/core';
import { type KeyboardEvent, useMemo, useRef, useState } from 'react';
import { Dialog, DialogActions } from '@ein/ui/components';
import { PEOPLE_ROOT } from '@archive/paths';
import { byNameMatch, namesHaveWords, nameWords } from '@archive/people/name-match';
import { notify } from '@ein/ui/signals';
import type { PersonEntry } from '../hooks/usePeople.ts';
import { personLabel } from '../../components/EntityPicker.tsx';
import { PersonOption } from './PersonOption.tsx';
import { rememberPerson } from '../lib/recent-people.ts';
import { useEscapeCloses } from '../../media/hooks/useEscapeCloses.ts';

type Props = {
  /** Everyone already named, offered as the box fills. */
  named: PersonEntry[];
  /**
   * Someone already named: picked from the list, or their name typed out. False when nothing moved to
   * them, which the caller has said why: the box then does not say they were added to.
   */
  onPick: (person: PersonEntry) => Promise<boolean>;
  /** A name nobody has yet, once its new person is confirmed; the new person's path, when known. */
  onNew: (name: string) => Promise<string | void>;
  /** Told when the question whether to make a new person opens and closes, which owns Escape meanwhile. */
  onConfirming?: (open: boolean) => void;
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
 * Each person by the line the name box lists them as — "name (full name)" — kept apart when two
 * would read the same.
 */
export function usePersonLines(named: PersonEntry[]): Map<string, PersonEntry> {
  return useMemo(() => {
    const map = new Map<string, PersonEntry>();
    for (const person of named) {
      const base = personLabel(person);
      let line = base;
      for (let n = 2; map.has(line); n++) line = `${base} · ${n}`;
      map.set(line, person);
    }
    return map;
  }, [named]);
}

/**
 * "Who is this?", for an unidentified person or for one face. Nothing is saved until Enter or the
 * form's button: a person clicked in the list only fills the box, while Enter on one highlighted with
 * the arrows saves at once. A name that is someone already named picks them; any other name asks
 * first whether to make a new person by it. What either does is the caller's: name the person or fold
 * them into someone, or move the face. The list shows each person's full name beside the one they go
 * by, and their picture. On a card it is the box alone, and a click in it stays in it, so it does not
 * open the card.
 */
export function QuickName({ named, onPick, onNew, onDone, onBusy, onConfirming, form = false, label = 'Who is this?' }: Props) {
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  /** The new name waiting to be confirmed. */
  const [confirming, setConfirmingName] = useState<string | null>(null);
  /** The key being handled is Enter: an option it submits is saved, a clicked one only fills the box. */
  const byEnter = useRef(false);
  const byLabel = usePersonLines(named);
  const lines = useMemo(() => [...byLabel.keys()], [byLabel]);
  /**
   * The lines offered for what is typed, matched as the finder matches people: every typed word in one
   * of a person's names, so "Anna Andersson" offers "Anna B Andersson" — the best match first, so the
   * name typed out is not cut off below everyone sharing a surname. Nothing until something is typed:
   * the dialog's box has the keyboard as it opens, and a list of unrelated names dropped over the faces
   * and recordings would hide what it is for.
   */
  const offered = useMemo(() => {
    if (!value.trim()) return [];
    const words = nameWords(value);
    const namesOf = (line: string) => {
      const person = byLabel.get(line);
      return person ? [person.name, person.fullname, person.birthname] : [];
    };
    return byNameMatch(lines.filter((line) => namesHaveWords(words, namesOf(line))), value, namesOf).slice(0, 8);
  }, [byLabel, lines, value]);
  /** The box wants its list; it is open only while there is something in it. */
  const [listWanted, setListWanted] = useState(false);
  /** Whoever `typed` names: the line of the list it is, or the name they go by. */
  const personFor = (typed: string) => {
    const lower = typed.toLocaleLowerCase();
    return byLabel.get(typed) ?? named.find((person) => person.name.toLocaleLowerCase() === lower);
  };
  const name = value.trim();
  const existing = useMemo(() => name ? personFor(name) : undefined, [byLabel, named, name]);

  const confirmNew = (typed: string | null) => {
    setConfirmingName(typed);
    onConfirming?.(typed !== null);
  };
  // The question owns Escape while it is up, over the dialog or lightbox it is asked in.
  useEscapeCloses(confirming !== null, () => confirmNew(null));

  const submit = async (typed = name, confirmed = false) => {
    if (!typed || busy) return;
    const match = personFor(typed);
    if (!match && !confirmed) {
      confirmNew(typed);
      return;
    }
    confirmNew(null);
    setBusy(true);
    onBusy?.(true);
    try {
      if (match) {
        if (await onPick(match)) {
          rememberPerson(match.id);
          notify({ message: `Added to ${match.name}`, color: 'green' });
        }
      } else {
        const path = await onNew(typed);
        if (path) rememberPerson(path.split('/').pop()!);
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
      data={offered}
      filter={({ options }) => options}
      // An open list takes Escape, so one with nothing in it must not count as open.
      dropdownOpened={listWanted && offered.length > 0}
      onDropdownOpen={() => setListWanted(true)}
      onDropdownClose={() => setListWanted(false)}
      // A box that never showed its list is not told to close it.
      onBlur={() => setListWanted(false)}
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
      // Told before the box's own Enter, which submits a highlighted option at once.
      onKeyDown={(event) => {
        if (event.key !== 'Enter') return;
        byEnter.current = true;
        queueMicrotask(() => byEnter.current = false);
      }}
      wrapperProps={{
        onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => {
          if (event.key !== 'Enter' || event.defaultPrevented) return;
          event.preventDefault();
          void submit();
        },
      }}
      onOptionSubmit={(option) => {
        setValue(option);
        if (byEnter.current) void submit(option);
      }}
      onClick={(event) => event.stopPropagation()}
      onPointerDown={(event) => event.stopPropagation()}
      aria-label='Name this person'
      w='100%'
    />
  );
  const question = (
    <Dialog
      opened={confirming !== null}
      onClose={() => confirmNew(null)}
      closeOnEscape={false}
      title='A new person?'
      icon='user-plus'
      pattern='person'
      size='sm'
      floating
      // Above the dialog and the lightbox the box is in.
      zIndex={400}
    >
      <Text size='sm'>
        Nobody is called <b>{confirming}</b> yet. Make a new person by that name?
      </Text>
      <DialogActions>
        <Button variant='default' onClick={() => confirmNew(null)}>Cancel</Button>
        <Button data-autofocus onClick={() => confirming && void submit(confirming, true)}>Make {confirming}</Button>
      </DialogActions>
    </Dialog>
  );
  if (!form) {
    return (
      <>
        {box}
        {/* The question's clicks reach the card through React's tree, and would open it. */}
        <span onClick={(event) => event.stopPropagation()} onPointerDown={(event) => event.stopPropagation()}>{question}</span>
      </>
    );
  }

  return (
    <Group align='flex-end' gap='xs' wrap='nowrap'>
      {box}
      <Button onClick={() => submit()} loading={busy} disabled={!name} style={{ flexShrink: 0 }}>
        {existing ? `Add to ${existing.name}` : 'Name'}
      </Button>
      {question}
    </Group>
  );
}
