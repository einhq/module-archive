import type { DuplicateMember, DuplicateSet } from '@archive/media/api';
import { assertEquals } from '@std/assert';
import {
  answerPlan,
  answersOf,
  filesIn,
  gainsLine,
  goesIn,
  groupLine,
  groupPlan,
  groupTitle,
  groupVersions,
  judgeWords,
  lookedAt,
  shownOf,
  versionFacts,
  versionNames,
  versionsLine,
  viewOf,
} from '../versions.ts';
import { CATEGORY, filed, member, near, SCOPE, SENT } from './sets-fixture.ts';

const sent = (id: string, more: Partial<DuplicateMember> = {}) => member(id, { path: `${SCOPE}/WhatsApp/${id}.jpg`, ...SENT, ...more });
/** A small version of a library photo, and one of a photo in the import. */
const ofLibrary = (n: number, more: Partial<DuplicateMember> = {}) => near(`l${n}`, [sent(`s${n}`, more), filed(`l${n}`)], [[`s${n}`, `l${n}`]], { lesser: 'smaller' });
const ofImport = (n: number) => near(`a${n}`, [member(`a${n}`), sent(`s${n}`)], [[`a${n}`, `s${n}`]], { lesser: 'smaller' });
const labels = (set: DuplicateSet, chosen?: string) => answersOf(set, viewOf(set, chosen)).map(({ label, main }) => main ? `[${label}]` : label);
const plan = (set: DuplicateSet, answer: 'use' | 'remove' | 'both', chosen?: string) => answerPlan(SCOPE, set, viewOf(set, chosen), answer)!;

/** The library has a small one of `best`, of which the import has two more small ones: one alike to both, and one to the library's alone. */
const better = (more: Partial<DuplicateMember> = {}) =>
  near('lib', [
    member('best'),
    sent('s1', { copies: [{ id: 's1b', path: `${SCOPE}/s1b.jpg` }] }),
    sent('s2'),
    filed('lib', { width: 1000, height: 750, size: 90_000, takenAt: undefined, ...more }),
  ], [
    ['best', 'lib'],
    ['s1', 'lib'],
    ['s2', 'lib'],
    ['best', 's1'],
  ], { flags: ['staged-larger'], blocked: 'needs-review' });

Deno.test('sets that lose nothing worth keeping go in groups by why and where from, the largest first; a person judges the others', () => {
  const again = near('l9', [member('r', { path: `${SCOPE}/takeout/r.jpg`, size: 900_000 }), filed('l9')], [['r', 'l9']], { lesser: 'recompressed' });
  const unsure = near('a', [member('a'), member('b')], [['a', 'b']]);
  const blocked = { ...ofLibrary(8), blocked: 'keep-not-writable' as const };
  const { groups, judge } = groupVersions([again, ofLibrary(1), unsure, ofImport(3), ofLibrary(2), blocked]);
  assertEquals(groups.map((group) => [group.sets.map((set) => set.keep), group.folders]), [[['l1', 'l2'], [`${SCOPE}/WhatsApp`]], [['a3'], [`${SCOPE}/WhatsApp`]], [['l9'], [
    `${SCOPE}/takeout`,
  ]]]);
  assertEquals(judge, [unsure, blocked]);
  assertEquals(groups.map(groupTitle), [
    '2 smaller versions of library photos',
    '1 smaller version of a photo in this import',
    '1 library photo saved again, compressed harder',
  ]);
  assertEquals(groups.map(groupLine), [
    'At most 16% of the pixels, and no date. Keeps the library’s.',
    '16% of the pixels, and no date. Keeps the largest.',
    'The same pixels in a smaller file. Keeps the library’s.',
  ]);
  assertEquals(versionsLine(groups, judge), 'are versions of six photos. Four are plainly lesser versions and two photos need your eye.');
  assertEquals(versionsLine([], [unsure]), 'are versions of one photo. One photo needs your eye.');
  assertEquals(filesIn([unsure, ofLibrary(1)]), 3);
  assertEquals(versionsLine(groupVersions([ofLibrary(1)]).groups, []), 'is a version of another photo. It is plainly the lesser one.');
  assertEquals(versionsLine([], [{ ...ofLibrary(1), lesser: undefined }]), 'is a version of another photo. It needs your eye.');

  const { id, doing, done, calls, files } = groupPlan(CATEGORY, groups[0], groups[0].sets);
  assertEquals([id, doing, done(2), files], [groups[0].id, 'Removing 2 look-alikes from WhatsApp', '2 look-alikes removed from WhatsApp', 2]);
  assertEquals(calls, [`staging dedupe '${SCOPE}' 'near:s1' 'near:s2'`]);
});

Deno.test('what a group’s files know and those kept do not is said, and their byte copies are counted with them', () => {
  const told = ofLibrary(1, { carries: ['description', 'labels'], copies: [{ id: 'c', path: `${SCOPE}/c.jpg` }], takenAt: '2021-07-04' });
  const { groups: [group] } = groupVersions([{ ...told, carries: ['description', 'labels'] }]);
  assertEquals(groupLine(group), 'At most 16% of the pixels. Keeps the library’s, which gets their description and labels.');
  assertEquals([goesIn(group.sets), groupTitle(group)], [2, '2 smaller versions of a library photo']);
  const wider = { ...ofLibrary(1, { width: 1610, takenAt: '2021-07-04' }), carries: ['labels' as const] };
  assertEquals(groupLine(groupVersions([wider]).groups[0]), '16% of the pixels. Keeps the library’s, which gets its labels.');
  assertEquals(groupLine(groupVersions([wider, ofLibrary(2)]).groups[0]), 'At most 17% of the pixels. Keeps the library’s, which gets their labels.');
  assertEquals(gainsLine(group.sets[0], viewOf(group.sets[0])), 'The one kept gets its description and labels.');
});

Deno.test('a set shows the file kept first and those that go last, and another staged one is kept when it is chosen', () => {
  const set = near('b', [member('a'), sent('s'), member('b'), member('c')], [['a', 's'], ['b', 's'], ['b', 'c']], { flags: ['several-originals'] });
  const view = viewOf(set);
  assertEquals([view.members.map(({ id }) => id), [...view.goes], view.better], [['b', 'a', 's', 'c'], ['s', 'c'], null]);
  const chosen = viewOf(set, 'a');
  assertEquals([chosen.keep, chosen.members.map(({ id }) => id), [...chosen.goes]], ['a', ['a', 'b', 'c', 's'], ['s']]);
  assertEquals([labels(set), labels(set, 'a')], [['[Remove the other 2]', 'Keep all four'], ['[Remove the smaller one]', 'Keep all four']]);
  assertEquals(plan(set, 'remove', 'a').calls, [`staging dedupe '${SCOPE}' 'near:a' --keep 'a'`]);
  assertEquals(viewOf(ofLibrary(1), 's1').keep, 'l1', 'a library photo stays, whatever is chosen beside it');
});

Deno.test('a staged photo better than the library’s takes its place, and the others alike to it go', () => {
  const set = better();
  const view = viewOf(set);
  assertEquals([view.members.map(({ id }) => id), [...view.goes].sort(), view.use?.where], [['best', 's2', 'lib', 's1'], ['lib', 's1'], 'Lake weekend']);
  assertEquals(judgeWords(set, view), { title: 'Better than the one in the library', about: 'The library’s has 6% of its pixels.' });
  assertEquals(labels(set), ['[Use this one in Lake weekend]', 'Keep all four', 'Remove all three']);
  const { doing, done, calls, files, reread } = plan(set, 'use');
  assertEquals(calls, [`staging replace '/archive/albums/lake/lib.jpg' '${SCOPE}/best.jpg'`, `staging dedupe '${SCOPE}' 'near:s1' --keep 'best'`]);
  assertEquals([doing, files, reread], ['Putting best.jpg in Lake weekend', 3, true]);
  assertEquals([done(1), done(3)], [
    'best.jpg is in Lake weekend now. The one it replaced is in the trash',
    'best.jpg is in Lake weekend now. The one it replaced and 2 look-alikes are in the trash',
  ]);
  assertEquals(plan(set, 'remove').calls, [`staging dedupe '${SCOPE}' 'near:best'`]);

  const pair = near('lib', [member('best'), filed('lib', { ...SENT, album: undefined })], [['best', 'lib']]);
  assertEquals(labels(pair), ['[Use this one in the library]', 'Keep both', 'Remove this one']);
  assertEquals([plan(pair, 'use').calls.length, plan(pair, 'use').files, plan(pair, 'use').reread], [1, 1, false]);
  const harder = near('lib', [member('best'), filed('lib', { size: 900_000 })], [['best', 'lib']]);
  assertEquals(judgeWords(harder, viewOf(harder)).about, 'The library’s has as many pixels, compressed harder.');
});

Deno.test('the other staged ones are removed in the sets they are in once the best has left', () => {
  const small = ['s1', 's2', 's3', 's4'].map((id) => sent(id));
  const between = sent('x');
  const alike: [string, string][] = [...small.map(({ id }): [string, string] => [id, 'best']), ['best', 'lib'], ['s1', 's2'], ['s3', 'x'], ['x', 's4']];
  const set = near('lib', [member('best'), ...small, between, filed('lib', SENT)], alike);
  assertEquals(plan(set, 'use').calls.slice(1), [`staging dedupe '${SCOPE}' 'near:s1' --keep 'best'`, `staging dedupe '${SCOPE}' 'near:s3' --keep 'best'`]);
});

Deno.test('a better one that cannot take the library’s place is kept beside it, unless a person says otherwise', () => {
  const set = better({ replaceable: false });
  const view = viewOf(set);
  assertEquals([view.members.map(({ id }) => id), view.goes.size, view.use, view.better?.id], [['lib', 'best', 's1', 's2'], 0, null, 'best']);
  assertEquals(judgeWords(set, view).about, 'The library’s has 6% of its pixels. You cannot put this one in its place in Lake weekend.');
  assertEquals(labels(set), ['[Keep all four]', 'Remove all three']);
  assertEquals([answerPlan(SCOPE, set, view, 'use'), gainsLine(set, view)], [null, null]);
  const pixels = versionFacts(view.members, view.goes).differ.find((fact) => fact.label === 'Pixels');
  assertEquals(pixels?.cells.map((cell) => cell.mark), ['less', 'best', 'less', 'less']);
});

Deno.test('what a set asks a person is said, with what tells the answer', () => {
  const words = (set: DuplicateSet) => Object.values(judgeWords(set, viewOf(set)));
  const [a, b] = [member('a'), member('b')];
  assertEquals(words(near('a', [a, b], [['a', 'b']])), ['Two versions of one photo', '97% alike.']);
  const either = [['a', 's'], ['b', 's']] as [string, string][];
  assertEquals(words(near('a', [a, b, sent('s')], either, { flags: ['several-originals'] })), [
    'A smaller version of one of two photos',
    'It could come from either of the two, so both stay.',
  ]);
  const dated = (takenAtSource: string) => words(near('a', [{ ...a, takenAtSource: 'name' }, sent('s', { takenAt: '2021-07-04T12:15:30', takenAtSource })], [['a', 's']]));
  assertEquals(dated('camera'), ['Two versions of one photo', 'Only the smaller one knows when it was taken.']);
  assertEquals(dated('manual'), ['Two versions of one photo', '97% alike.']);
  const blocked = near('l', [sent('s'), filed('l')], [['s', 'l']], { blocked: 'keep-not-writable', carries: ['labels'] });
  assertEquals(words(blocked), ['Two versions of one photo', 'The one kept would get the others’ labels, and you may not change it.']);
  assertEquals(labels(blocked), ['[Keep both]']);
});

Deno.test('keeping every file says none of them is the other, and is undone by taking that back', () => {
  const { calls, done, files, undo } = plan(ofLibrary(1), 'both');
  assertEquals([calls, done(0), files], [[`staging separate --mutual '${SCOPE}/WhatsApp/s1.jpg' '/archive/albums/lake/l1.jpg'`], 'Both kept', 0]);
  assertEquals(undo, [`${calls[0]} --off`]);
  assertEquals(plan(better(), 'both').done(0), 'All four kept');
});

Deno.test('only what differs is compared, the better value marked, and the rest said in one line', () => {
  const files = [member('a', { camera: '/cameras/camera-a' }), sent('s', { width: 1600, height: 1200 })];
  const { differ, same } = versionFacts(files, new Set(['s']));
  assertEquals(differ.map(({ label, cells }) => [label, ...cells.map(({ text, mark }) => mark ? `${text} (${mark})` : text)]), [
    ['Name', 'a.jpg', 's.jpg'],
    ['Pixels', '4000×3000 (best)', '1600×1200 (less)'],
    ['File size', '2.9 MB (best)', '293 KB (less)'],
    ['Taken', `${differ[3].cells[0].text} (best)`, 'no date (less)'],
    ['Camera', 'camera a', 'not known'],
  ]);
  assertEquals(same, 'The same in both: JPEG');
  // Neither of two that stay is less than the other for being equal to it.
  const both = versionFacts([member('a'), member('b'), sent('s')], new Set(['s'])).differ.find((fact) => fact.label === 'Pixels');
  assertEquals(both?.cells.map((cell) => cell.mark), ['best', 'best', 'less']);
});

Deno.test('a version is called by where it lies, its size where several lie there, and its name where that is the same too', () => {
  assertEquals(versionNames(CATEGORY, [filed('l'), sent('s')]), ['The library’s', 'WhatsApp']);
  assertEquals(versionNames(CATEGORY, [member('a'), sent('s'), sent('t', { width: 960, height: 720 })]), ['Inbox', '1,600 px', '960 px']);
  assertEquals(versionNames(CATEGORY, [sent('s'), sent('t')]), ['s.jpg', 't.jpg']);
});

Deno.test('a card with more versions than fit shows the one kept, some that go and some that stay', () => {
  const small = ['s1', 's2', 's3', 's4'].map((id) => sent(id));
  const view = viewOf(near('a', [member('a'), ...small], small.map(({ id }): [string, string] => ['a', id])));
  assertEquals([shownOf(view, 3).map(({ id }) => id), shownOf(view, 5).length], [['a', 's1', 's2'], 5]);
});

Deno.test('a group decided one by one says how many were removed and how many kept', () => {
  assertEquals([lookedAt([false]), lookedAt([true, false, false]), lookedAt([true, true])], [
    'Looked at: 1 removed',
    'All three looked at: 2 removed, 1 kept as it is',
    'Both looked at: 2 kept as they are',
  ]);
});
