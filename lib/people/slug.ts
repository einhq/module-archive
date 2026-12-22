/**
 * Names -> path segments. Import-free, so the server and the UI make the same one of a name.
 *
 * Letters are transliterated rather than dropped: "Åsa Öberg" without its non-ASCII letters would
 * be `sa_berg`.
 */

/** The letters that do not come apart into a base letter and an accent, and those that read as another. */
const TRANSLITERATE: Record<string, string> = {
  ø: 'o',
  æ: 'ae',
  œ: 'oe',
  ß: 'ss',
  ð: 'd',
  đ: 'd',
  þ: 'th',
  ł: 'l',
};

/** `text` in lower case, its letters in ASCII where they have a counterpart there. */
const plainLetters = (text: string): string => {
  let out = '';
  for (const letter of text.normalize('NFC').toLowerCase()) out += TRANSLITERATE[letter] ?? letter;
  return out.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
};

/** `text` as lower-case words joined by hyphens, such as an event's type in its name: `first-day-of-school`. */
export const hyphenSlug = (text: string): string => plainLetters(text).replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

/**
 * A name as the path segment of a person or a location: `Capital_Underscore`, a double name keeping
 * its hyphen (`Åsa Öberg` -> `Asa_Oberg`, `Karl-Erik Ek` -> `Karl-Erik_Ek`). However the name is
 * capitalised it gives the same slug, and a slug gives itself. Empty when the name has no letter
 * or digit.
 */
export const slugifyName = (name: string): string =>
  plainLetters(name)
    .replace(/[^a-z0-9-]+/g, '_')
    .replace(/_*-[-_]*/g, (run) => run === '-' ? '-' : '_')
    .replace(/^[-_]+|[-_]+$/g, '')
    .replace(/(^|[-_])([a-z])/g, (_match, before: string, letter: string) => before + letter.toUpperCase());

/** A slug of lower-case words and hyphens, and the number that sets it apart from an equal one. */
const HYPHENATED = /^([a-z0-9]+(?:-[a-z0-9]+)*?)(?:-\d+)?$/;

/**
 * The slug a person at `slug` has in the style of `slugifyName`; the same one when it is in it.
 * Lower-case words and hyphens do not say which hyphen was a double name's, so `name` does where the
 * slug was made of it.
 */
export const styledSlug = (slug: string, name?: string): string => {
  const words = HYPHENATED.exec(slug)?.[1];
  if (words === undefined) return slugifyName(slug);
  const whole = name === undefined ? '' : hyphenSlug(name);
  return name !== undefined && (whole === words || whole === slug) ? slugifyName(name) : slugifyName(words.replaceAll('-', ' '));
};

/**
 * The slug each of `people` has in the style of `slugifyName`, by the one they have now: their own
 * where it is in it, else `styledSlug`'s, numbered (`-2`, `-3`, …) where another person has it. The
 * same people get the same slugs, in whatever order they come.
 */
export const styledSlugs = (people: { slug: string; name?: string }[]): Map<string, string> => {
  const styled = new Map(people.map(({ slug, name }) => [slug, styledSlug(slug, name) || slug]));
  const taken = new Set([...styled].filter(([slug, to]) => slug === to).map(([slug]) => slug));
  for (const slug of [...styled.keys()].sort()) {
    const stem = styled.get(slug)!;
    if (stem === slug) continue;
    let free = stem;
    for (let n = 2; taken.has(free); n++) free = `${stem}-${n}`;
    taken.add(free);
    styled.set(slug, free);
  }
  return styled;
};
