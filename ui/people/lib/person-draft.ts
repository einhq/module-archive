import { shq } from '@ein/ui/lib';
import type { DateQualifier } from '@archive/people/date-qualifier';
import type { PersonContact, PersonDetail, PersonInfo } from '../hooks/usePeople.ts';

/** A person's facts as a form holds them. */
export type ProfileDraft = {
  name: string;
  fullname: string;
  birthname: string;
  gender: string | null;
  born: string;
  bornQualifier: DateQualifier | null;
  died: string;
  diedQualifier: DateQualifier | null;
  contacts: PersonContact[];
  details: PersonDetail[];
  allergies: string;
  description: string;
};

/** What `person` says now; a new person's form starts from only a name. */
export const draftFor = (person: Partial<PersonInfo>): ProfileDraft => ({
  name: person.name ?? '',
  fullname: person.fullname ?? '',
  birthname: person.birthname ?? '',
  gender: person.gender ?? null,
  born: person.born ?? '',
  bornQualifier: person.bornQualifier ?? null,
  died: person.died ?? '',
  diedQualifier: person.diedQualifier ?? null,
  contacts: person.contact ?? [],
  details: person.details ?? [],
  allergies: person.allergies ?? '',
  description: person.description ?? '',
});

/**
 * The `person-update` that writes `draft` to the person at `path`, every field of it, so one left
 * empty is cleared. Throws what is wrong with it, for the form to show.
 */
export const personUpdateCommand = (path: string, draft: ProfileDraft): string => {
  const name = draft.name.trim();
  if (!name) {
    throw new Error('a name is needed');
  }
  const contacts = draft.contacts
    .map((contact) => ({ type: contact.type.trim(), data: contact.data.trim() }))
    .filter((contact) => contact.type || contact.data);
  if (contacts.some((contact) => !contact.type || !contact.data)) {
    throw new Error('each contact needs both a type and details');
  }
  const details = draft.details
    .map((detail) => ({ key: detail.key.trim(), value: detail.value.trim() }))
    .filter((detail) => detail.key || detail.value);
  if (details.some((detail) => !detail.key || !detail.value)) {
    throw new Error('each detail needs both a name and a value');
  }

  // `person-update` owns the rules — what a date or a gender may be — and clears a field given empty.
  // `--flag=value`, never two words: a value may start with a dash.
  const fields: Array<[string, string]> = [
    ['name', name],
    ['fullname', draft.fullname.trim()],
    ['birthname', draft.birthname.trim()],
    ['born', draft.born.trim()],
    ['born-qualifier', draft.bornQualifier ?? ''],
    ['died', draft.died.trim()],
    ['died-qualifier', draft.diedQualifier ?? ''],
    ['allergies', draft.allergies.trim()],
    ['description', draft.description.trim()],
    ['gender', draft.gender ?? ''],
    ['contact', contacts.length ? JSON.stringify(contacts) : ''],
    ['details', details.length ? JSON.stringify(details) : ''],
  ];
  return `person-update ${shq(path)} ${fields.map(([key, value]) => `--${key}=${shq(value)}`).join(' ')}`;
};
