import { assertEquals } from '@std/assert';
import { COPY_HELP, COPY_KEYS, matchKey, placeOf, THROUGH_HELP, THROUGH_KEYS, VERSION_HELP, VERSION_KEYS } from '../duplicate-keys.ts';
import { parseKeys } from '../triage-keys.ts';

const press = (key: string, mods: Partial<Record<'shiftKey' | 'altKey' | 'ctrlKey' | 'metaKey', boolean>> = {}) => ({
  key,
  shiftKey: false,
  altKey: false,
  ctrlKey: false,
  metaKey: false,
  ...mods,
});

Deno.test('no key is bound twice in a table, and the overlay lists each of them once', () => {
  for (const [table, help] of [[COPY_KEYS, COPY_HELP], [VERSION_KEYS, VERSION_HELP], [THROUGH_KEYS, THROUGH_HELP]] as const) {
    const bound = table.map((entry) => parseKeys(entry.keys).key);
    assertEquals(bound.length, new Set(bound).size, help.group);
    assertEquals(help.entries.flatMap((entry) => entry.keys.split(' ')).sort(), table.map((entry) => entry.keys).sort(), help.group);
  }
  assertEquals(THROUGH_HELP.entries[0], { keys: 'Space →', label: 'Show the other version' });
});

Deno.test('a key does what its table says, whatever the case of its letter, and nothing with another key held', () => {
  assertEquals([matchKey(press('j'), COPY_KEYS), matchKey(press('J'), COPY_KEYS), matchKey(press(' '), COPY_KEYS), matchKey(press('Enter'), VERSION_KEYS)], [
    'next',
    'next',
    'open',
    'apply',
  ]);
  assertEquals([matchKey(press('ArrowRight'), THROUGH_KEYS), matchKey(press('u'), THROUGH_KEYS), matchKey(press('Escape'), THROUGH_KEYS)], ['flip', 'use', 'close']);
  assertEquals([matchKey(press('q'), COPY_KEYS), matchKey(press('J', { shiftKey: true }), COPY_KEYS)], [undefined, undefined]);
  for (const mod of ['altKey', 'ctrlKey', 'metaKey']) assertEquals(matchKey(press('z', { [mod]: true }), COPY_KEYS), undefined, mod);
});

Deno.test('a digit chooses the folder of that rank', () => {
  assertEquals(['1', '3', '5'].map((key) => placeOf(matchKey(press(key), COPY_KEYS)!)), [0, 2, 4]);
  assertEquals([matchKey(press('6'), COPY_KEYS), placeOf('apply')], [undefined, undefined]);
});
