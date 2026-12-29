import { assertEquals } from '@std/assert';
import {
  countWord,
  droppedPaths,
  dropsMember,
  fileDuplicates,
  gainWords,
  groupDuplicates,
  inWords,
  listOf,
  memberWhere,
  mergeRead,
  namedSetsCommand,
  resolveCommands,
  separateCommand,
  setsCommand,
  undoCommands,
} from '../duplicate-sets.ts';
import { copies, filed, member, near, SCOPE } from './sets-fixture.ts';

Deno.test('only files with the same bytes are called copies, and a count is said in words up to ten', () => {
  assertEquals([countWord('exact', 1), countWord('exact', 2_000)], ['1 copy', `${(2_000).toLocaleString()} copies`]);
  assertEquals([countWord('near', 1), countWord('near', 2)], ['1 look-alike', '2 look-alikes']);
  assertEquals([inWords(1), inWords(10), inWords(11)], ['one', 'ten', '11']);
  assertEquals([listOf([]), listOf(['a']), listOf(['a', 'b']), listOf(['a', 'b', 'c'])], ['', 'a', 'a and b', 'a, b and c']);
});

Deno.test('what the kept file gains is named once each, also what two fields call the same', () => {
  assertEquals(gainWords([]), null);
  assertEquals(gainWords(['description', 'faces', 'people', 'versions']), 'description, people and RAW files');
});

Deno.test('the commands quote the paths they name, and give one call at most 250 sets', () => {
  assertEquals(resolveCommands(`${SCOPE}/it's`, ['exact:a', 'exact:b'], "--from '/x'"), [`staging dedupe '${SCOPE}/it'\\''s' 'exact:a' 'exact:b' --from '/x'`]);
  const calls = resolveCommands(SCOPE, Array.from({ length: 501 }, (_, i) => `exact:${i}`));
  assertEquals(calls.map((call) => call.split(' ').length - 3), [250, 250, 1]);
  assertEquals(calls[2], `staging dedupe '${SCOPE}' 'exact:500'`);
  assertEquals(resolveCommands(SCOPE, []), []);
  assertEquals(setsCommand(`${SCOPE}/a.jpg`, `${SCOPE}/b.jpg`), `staging duplicates '${SCOPE}/a.jpg' '${SCOPE}/b.jpg'`);
  assertEquals(namedSetsCommand(SCOPE, ['near:a']), `staging duplicates '${SCOPE}' 'near:a'`);
});

Deno.test('undo takes the newest entries first, at most 20 a line', () => {
  const lines = undoCommands(Array.from({ length: 23 }, (_, i) => `E${String(i).padStart(2, '0')}`));
  assertEquals([lines.length, lines[0].startsWith("staging undo 'E22' 'E21'"), lines[1]], [2, true, "staging undo 'E02' 'E01' 'E00'"]);
  assertEquals(undoCommands([]), []);
});

Deno.test('a list read again keeps its order: what is gone leaves unless it stays, and what is new comes last', () => {
  const held = [{ id: 'a', at: 1 }, { id: 'b', at: 1 }, { id: 'c', at: 1 }];
  const read = [{ id: 'd', at: 2 }, { id: 'c', at: 2 }, { id: 'a', at: 2 }];
  assertEquals(mergeRead(held, read, (each) => each.id, () => false), [{ id: 'a', at: 2 }, { id: 'c', at: 2 }, { id: 'd', at: 2 }]);
  assertEquals(mergeRead(held, read, (each) => each.id, (each) => each.id === 'b').map((each) => `${each.id}${each.at}`), ['a2', 'b1', 'c2', 'd2']);
});

Deno.test('a file of a set is placed in its album, in the library, or in its staged folder', () => {
  assertEquals(memberWhere(filed('l')), 'In the album Lake weekend');
  assertEquals(memberWhere(filed('l', { album: undefined })), 'In the library');
  assertEquals(memberWhere(member('a')), 'Staged in inbox');
  assertEquals(memberWhere(member('a', { path: '/home/anna/staging/files/phone/2024-06/a.jpg' })), 'Staged in phone/2024-06');
});

Deno.test('of look-alikes, keeping one drops only those alike to it, with their copies, and only in the category', () => {
  const elsewhere = '/home/anna/staging/files/phone/o.jpg';
  // A small one between two shots, and one of another category.
  const files = [member('a'), member('b'), member('s', { copies: [{ id: 's2', path: `${SCOPE}/s2.jpg` }] }), member('o', { path: elsewhere, inScope: false })];
  const set = near('a', files, [['a', 's'], ['b', 's'], ['s', 'o']]);
  assertEquals(['a', 'b', 's'].map((id) => dropsMember(set, 'a', id)), [false, false, true]);
  assertEquals(['a', 'b', 's'].map((id) => dropsMember(set, 's', id)), [true, true, false]);
  assertEquals(droppedPaths(set, 'a', SCOPE), [`${SCOPE}/s.jpg`, `${SCOPE}/s2.jpg`]);
  assertEquals(droppedPaths(set, 'b', SCOPE), [`${SCOPE}/s.jpg`, `${SCOPE}/s2.jpg`]);
  assertEquals(droppedPaths(set, 's', SCOPE), [`${SCOPE}/a.jpg`, `${SCOPE}/b.jpg`]);
});

Deno.test('keeping all of a set names every file of it as apart from each other; a set of one has nothing to keep apart', () => {
  const set = near('l', [member('a'), member('b'), filed('l')], [['a', 'l'], ['b', 'l']]);
  assertEquals(separateCommand(set), `staging separate --mutual '${SCOPE}/a.jpg' '${SCOPE}/b.jpg' '/archive/albums/lake/l.jpg'`);
  assertEquals(separateCommand(near('a', [member('a')], [])), null);
});

Deno.test("a group's sets say what keeping the library's copies drops", () => {
  const library = copies('l', { existing: [filed('l')], discard: ['a', 'x'] });
  const within = copies('k', { discard: ['a', 'b'] });
  const blocked = copies('m', { existing: [filed('m')], discard: ['c'], bulk: false, blocked: 'keep-not-writable' });
  const smaller = near('l', [member('c'), filed('l')], [['c', 'l']]);
  const view = groupDuplicates([within, library, blocked, smaller], new Set(['a', 'b', 'c']));
  assertEquals(view.library, { keys: ['exact:l'], files: 1 }, 'a member it drops; a blocked set is left, and so is a look-alike, however safe');
});

Deno.test('staged files with identical files are marked by path with how many there are; look-alikes are not', () => {
  const within = copies('k', { discard: ['c', 'e'], staged: [member('k'), member('c'), member('e')] });
  const library = copies('l', { discard: ['n'], existing: [filed('l')], staged: [member('n')] });
  const alike = near('m', [member('m'), member('o')], [['m', 'o']]);
  const view = fileDuplicates([within, library, alike], new Set(['k', 'c', 'n', 'm'].map((id) => `${SCOPE}/${id}.jpg`)));
  assertEquals([...view.badges], [
    [`${SCOPE}/k.jpg`, { files: 3, library: false }],
    [`${SCOPE}/c.jpg`, { files: 3, library: false }],
    [`${SCOPE}/n.jpg`, { files: 2, library: true }],
  ]);
  assertEquals(view.setOf.get(`${SCOPE}/n.jpg`), library);
});
