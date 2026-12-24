/**
 * Names -> path segments, of people, locations, albums, cameras and events. It imports only `@ein/paths`,
 * so the server and the UI make the same one of a name.
 */
import { asciiLetters, slugifyName } from '@ein/paths';

/** A name as the path segment of a person, a location or an album. */
export { slugifyName };

/** `text` as lower-case words joined by hyphens, such as an event's type in its name: `first-day-of-school`. */
export const hyphenSlug = (text: string): string => asciiLetters(text.toLowerCase()).replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

/**
 * A camera's name as its path segment: as `slugifyName`'s, but a word with a capital in it keeps its
 * letters as they are, since they tell one model from another (`Canon EOS 5D Mark III` ->
 * `Canon_EOS_5D_Mark_III`, `iPhone 4S` -> `iPhone_4S`). A slug gives itself.
 */
export const slugifyCameraName = (name: string): string => slugifyName(name, { keepCapitals: true });

/** What makes a slug of a name: `slugifyName`, or for a camera `slugifyCameraName`. */
export type Slugify = (name: string) => string;

/** A slug of lower-case words and hyphens. */
const HYPHENATED = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** The number that sets a slug apart from an equal one, counted from 2; a longer number may be a year, or of the name. */
const COUNTED = /-[2-9]$/;

/**
 * The slug a node at `slug` has in the style of `slugify`; the same one when it is in it. Lower-case
 * words and hyphens do not say which hyphen was a double name's, nor whether a number at the end
 * sets the slug apart from an equal one, so `name` does where the slug was made of it. Any other
 * slug keeps all its words, its number too: `christmas-2019` -> `Christmas_2019`.
 */
export const styledSlug = (slug: string, name?: string, slugify: Slugify = slugifyName): string => {
  const same = slugify(slug);
  if (same === slug || !HYPHENATED.test(slug)) return same;
  const made = name === undefined ? '' : hyphenSlug(name);
  return name !== undefined && (made === slug || made === slug.replace(COUNTED, '')) ? slugify(name) : slugify(slug.replaceAll('-', ' '));
};

/**
 * The slug each of `nodes`, all of one folder, has in the style of `slugify`, by the one they have
 * now: their own where it is in it, else `styledSlug`'s, numbered (`-2`, `-3`, …) where another has
 * it. The same nodes get the same slugs, in whatever order they come.
 */
export const styledSlugs = (nodes: { slug: string; name?: string }[], slugify: Slugify = slugifyName): Map<string, string> => {
  const styled = new Map(nodes.map(({ slug, name }) => [slug, styledSlug(slug, name, slugify) || slug]));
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
