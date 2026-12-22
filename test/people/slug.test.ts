/** The slug a name gives, and the one a slug in another style becomes. */

import { assertEquals } from '@std/assert';
import { hyphenSlug, slugifyName, styledSlug, styledSlugs } from '../../lib/people/slug.ts';

Deno.test('slugifyName writes a name as Capital_Underscore, its letters transliterated', () => {
  assertEquals(slugifyName('Åsa Öberg'), 'Asa_Oberg');
  assertEquals(slugifyName('Anna Andersson'), 'Anna_Andersson');
  assertEquals(slugifyName('Renée Ekström'), 'Renee_Ekstrom');
  assertEquals(slugifyName('Søren Kjær'), 'Soren_Kjaer');
  assertEquals(slugifyName('Sigríður Þórsdóttir'), 'Sigridur_Thorsdottir');
  assertEquals(slugifyName('Weiß'), 'Weiss');
  assertEquals(slugifyName('Begoña Muñoz'), 'Begona_Munoz');
  assertEquals(slugifyName('François'), 'Francois');
});

Deno.test('slugifyName keeps the hyphen of a double name, and turns everything else between words into one underscore', () => {
  assertEquals(slugifyName('Jean-Luc  Picard'), 'Jean-Luc_Picard');
  assertEquals(slugifyName("O'Brien, Miles"), 'O_Brien_Miles');
  assertEquals(slugifyName('Anna (née Berg)'), 'Anna_Nee_Berg');
  assertEquals(slugifyName('Anna - Berg'), 'Anna_Berg');
  assertEquals(slugifyName('  spaced  '), 'Spaced');
  assertEquals(slugifyName('-Anna_'), 'Anna');
});

Deno.test('slugifyName gives one slug however the name is capitalised, and a slug gives itself', () => {
  for (const name of ['Anna-Lisa von Berg', 'ANNA-LISA VON BERG', 'anna-lisa von berg', 'Anna-Lisa_Von_Berg']) {
    assertEquals(slugifyName(name), 'Anna-Lisa_Von_Berg');
  }
  assertEquals(slugifyName('Anna_Berg-2'), 'Anna_Berg-2');
});

Deno.test('a name without a letter or digit gives an empty slug', () => {
  assertEquals(slugifyName('???'), '');
  assertEquals(slugifyName(''), '');
  assertEquals(hyphenSlug('???'), '');
});

Deno.test('hyphenSlug writes lower-case words and hyphens', () => {
  assertEquals(hyphenSlug('First day of school'), 'first-day-of-school');
  assertEquals(hyphenSlug('Återträff'), 'atertraff');
});

Deno.test('styledSlug keeps a slug in the style, and writes another in it', () => {
  assertEquals(styledSlug('Anna_Berg', 'Anna Lind'), 'Anna_Berg');
  assertEquals(styledSlug('Anna_Berg-2'), 'Anna_Berg-2');
  assertEquals(styledSlug('Åsa_Öberg_1', 'Åsa Öberg'), 'Asa_Oberg_1');
  assertEquals(styledSlug('Karl_"Kalle"_Ek_'), 'Karl_Kalle_Ek');
  assertEquals(styledSlug('Bo_ek'), 'Bo_Ek');
});

Deno.test('styledSlug takes a hyphenated slug from the name it was made of, else from its words', () => {
  assertEquals(styledSlug('karl-erik-ek', 'Karl-Erik Ek'), 'Karl-Erik_Ek');
  assertEquals(styledSlug('asa-oberg-2', 'Åsa Öberg'), 'Asa_Oberg');
  assertEquals(styledSlug('asa-oberg', 'Åsa Lind'), 'Asa_Oberg');
  assertEquals(styledSlug('karl-erik-ek'), 'Karl_Erik_Ek');
  assertEquals(styledSlug('anna'), 'Anna');
});

Deno.test('styledSlugs numbers the people who would share a slug, the same way whatever their order', () => {
  const people = [
    { slug: 'asa-oberg-2', name: 'Åsa Öberg' },
    { slug: 'asa-oberg', name: 'Åsa Öberg' },
    { slug: 'Åsa_Öberg', name: 'Åsa Öberg' },
    { slug: 'Bo_Ek', name: 'Bo Ek' },
    { slug: 'bo-ek', name: 'Bo Ek' },
    { slug: '?', name: '?' },
  ];
  const expected = { 'asa-oberg': 'Asa_Oberg', 'asa-oberg-2': 'Asa_Oberg-2', 'Åsa_Öberg': 'Asa_Oberg-3', 'Bo_Ek': 'Bo_Ek', 'bo-ek': 'Bo_Ek-2', '?': '?' };
  assertEquals(Object.fromEntries(styledSlugs(people)), expected);
  assertEquals(Object.fromEntries(styledSlugs(people.toReversed())), expected);
});
