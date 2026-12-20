export const PERSON_GENDERS = ['male', 'female', 'other', 'unknown'] as const;
export type PersonGender = typeof PERSON_GENDERS[number];

export type PersonContact = {
  type: string;
  data: string;
};

/** A fact about a person that is not an event, as a key and its value: `Occupation`, `Farmer`. */
export type PersonDetail = {
  key: string;
  value: string;
};

export type PersonAttrs = {
  name: string;
  fullname?: string | null;
  birthname?: string | null;
  description?: string | null;
  gender?: PersonGender | null;
  /** ISO date YYYY[-MM[-DD]] */
  born?: string | null;
  /** ISO date YYYY[-MM[-DD]] */
  died?: string | null;
  /** How sure `born` and `died` are (`@archive/people/date-qualifier`); absent when exact. */
  bornQualifier?: 'about' | 'before' | 'after' | null;
  diedQualifier?: 'about' | 'before' | 'after' | null;
  contact?: PersonContact[] | null;
  /** Facts that are not events, such as an occupation or a title, in the order given. */
  details?: PersonDetail[] | null;
  /** free-text allergy notes */
  allergies?: string | null;
};

export const NODE_TYPE_PERSON = 'person';
