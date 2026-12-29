/**
 * The rules a duplicate set is resolved by (`@archive/staging/duplicate-rules`): the library file
 * is always kept, else the first staged one or a person's choice; only copies in the folder read
 * go; what the kept file would gain mirrors the fill-only merge; and what blocks a set. Of
 * look-alikes, only those alike to the file kept go, what makes them all lesser versions of it is
 * said, and only a plainly lesser version of a library picture goes unasked. A name with a copy's
 * mark is told from one that only ends in a number.
 */
import {
  carriesOf,
  decideExactSet,
  decideNearSet,
  type ExactSetInput,
  isCopyNameOf,
  namesDiffer,
  type NearLink,
  type NearRuleFile,
  type RuleFile,
  unionFields,
} from '@archive/staging/duplicate-rules';
import { assertEquals } from '@std/assert';

const file = (id: string, more: Partial<RuleFile> = {}): RuleFile => ({
  id,
  place: 'inbox',
  inScope: true,
  size: 100,
  hasPosition: false,
  labels: [],
  starred: false,
  hasComments: false,
  hasPeople: false,
  hasSidecar: false,
  hasVersions: false,
  hasPhotographer: false,
  ...more,
});

const input = (more: Partial<ExactSetInput> = {}): ExactSetInput => ({
  original: file('a'),
  originalId: 'a',
  copies: [file('b'), file('c')],
  keepWritable: () => true,
  ...more,
});

Deno.test('a library original is kept over every staged copy, as the library', () => {
  const rules = decideExactSet(input({ original: file('a', { place: 'library', inScope: false }) }));
  assertEquals([rules.keep, rules.discard], ['a', ['b', 'c']]);
  assertEquals(rules.reasons, [{ rule: 'library', keep: 'a', over: 'b' }, { rule: 'library', keep: 'a', over: 'c' }]);
  assertEquals([rules.bulk, rules.blocked, rules.reclaimableBytes, rules.flags], [true, undefined, 200, []]);
});

Deno.test('within the inbox the first staged file is kept, and a chosen one instead when named', () => {
  const first = decideExactSet(input());
  assertEquals([first.keep, first.discard, first.reasons[0].rule], ['a', ['b', 'c'], 'earliest']);
  const chosen = decideExactSet(input({ chosen: 'c' }));
  assertEquals([chosen.keep, chosen.discard, chosen.reasons.map((reason) => reason.rule)], ['c', ['a', 'b'], ['chosen', 'chosen']]);
  // A choice of a file not in the set is no choice.
  assertEquals(decideExactSet(input({ chosen: 'z' })).keep, 'a');
});

Deno.test('only copies in the folder read are dropped; the others flag the set', () => {
  const rules = decideExactSet(input({ copies: [file('b'), file('c', { inScope: false })] }));
  assertEquals([rules.discard, rules.flags], [['b'], ['outside-scope']]);
  // A staged original outside the folder stays, and is the kept file.
  const away = decideExactSet(input({ original: file('a', { inScope: false }) }));
  assertEquals([away.keep, away.discard, away.flags], ['a', ['b', 'c'], []]);
});

Deno.test('a set whose original is not found is blocked, and gains nothing', () => {
  const rules = decideExactSet(input({ original: undefined }));
  assertEquals([rules.keep, rules.discard, rules.gains, rules.bulk, rules.blocked], ['a', ['b', 'c'], [], false, 'keep-gone']);
});

Deno.test('a kept file that would be filled in must be writable; a star needs no write', () => {
  const described = input({ copies: [file('b', { description: 'Lake at dawn' })], keepWritable: () => false });
  const blocked = decideExactSet(described);
  assertEquals([blocked.gains, blocked.bulk, blocked.blocked], [['description'], false, 'keep-not-writable']);
  const starred = decideExactSet({ ...described, copies: [file('b', { starred: true })] });
  assertEquals([starred.gains, starred.bulk, starred.blocked], [['star'], true, undefined]);
});

Deno.test('what a copy carries mirrors the fill-only merge', () => {
  const keep = file('k', { description: 'kept', labels: ['boat'], hasPosition: true });
  assertEquals(carriesOf(keep, file('d', { description: 'other', labels: ['boat'], positionManual: true })), []);
  assertEquals(
    carriesOf(file('k'), file('d', { description: 'Lake', whenManual: '1974', positionManual: true, labels: ['boat'], starred: true, hasPeople: true, hasComments: true })),
    [
      'description',
      'time',
      'place',
      'labels',
      'star',
      'people',
      'comments',
    ],
  );
  // A typed month says nothing to a file whose own time is in it, but is a person's word about one whose time is not.
  const typed = file('d', { whenManual: '2019-06', takenAt: '2019-06' });
  assertEquals(['2019-06-14T10:12:33+02:00', '2019-07-01T00:12:33+02:00', '2019'].map((takenAt) => carriesOf(file('k', { takenAt }), typed)), [[], ['time'], ['time']]);
  assertEquals(carriesOf(file('k', { starred: true }), file('d', { starred: true })), []);
  assertEquals(carriesOf(file('k'), file('d', { hasPosition: true })), ['place']);
  // A paired sidecar goes over to a kept file that has none.
  assertEquals(carriesOf(file('k'), file('d', { hasSidecar: true, hasVersions: true, hasPhotographer: true })), ['photographer', 'sidecar', 'versions']);
  assertEquals(carriesOf(file('k', { hasVersions: true, hasPhotographer: true }), file('d', { hasVersions: true, hasPhotographer: true })), []);
  assertEquals(carriesOf(file('k', { hasSidecar: true }), file('d', { hasSidecar: true })), []);
  // A camera and a language are carried when a person said them, to a file nothing says them of.
  const said = file('d', { hasCamera: true, hasSaidCamera: true, hasSaidLanguage: true });
  assertEquals([carriesOf(file('k'), said), carriesOf(file('k', { hasCamera: true, hasSaidLanguage: true }), said)], [['camera', 'language'], []]);
  assertEquals(carriesOf(file('k'), file('d', { hasCamera: true })), []);
  assertEquals(unionFields([['star', 'labels'], ['description', 'labels']]), ['description', 'labels', 'star']);
});

const picture = (id: string, more: Partial<NearRuleFile> = {}): NearRuleFile => ({
  ...file(id),
  name: `${id}.jpg`,
  mimetype: 'image/jpeg',
  width: 4000,
  height: 3000,
  size: 1000,
  ...more,
});
const filed = (id: string, more: Partial<NearRuleFile> = {}) => picture(id, { place: 'library', inScope: false, ...more });
const small = { width: 2000, height: 1500, size: 300 };
const link = (a: string, b: string, more: Partial<NearLink> = {}): NearLink => ({ a, b, score: 0.97, capture: false, ...more });
const near = (files: NearRuleFile[], links: NearLink[], more: { chosen?: string } = {}) => decideNearSet({ files, links, keepWritable: () => true, ...more });

Deno.test('a smaller version of a library photo goes unasked, and so does one compressed again at its size', () => {
  assertEquals(near([picture('s', small), filed('l')], [link('s', 'l')]).bulk, true);
  const again = (more: Partial<NearRuleFile>, how: Partial<NearLink> = { capture: true }) => near([picture('s', { size: 400, ...more }), filed('l')], [link('s', 'l', how)]);
  assertEquals([again({}).bulk, again({}).flags], [true, []]);
  assertEquals([again({}, {}).bulk, again({}, {}).blocked], [false, 'needs-review'], 'not shown to be one capture');
  assertEquals(again({ size: 1500 }).bulk, false, 'more bytes than the library has: perhaps the original');
  assertEquals(again({ mimetype: 'image/heic' }).bulk, false, 'a better format');
  assertEquals(again({ size: undefined }).bulk, false, 'a size not known');
  assertEquals(near([picture('s', small), filed('l')], [link('s', 'l', { score: 0.93 })]).bulk, false, 'found by an older release at a lower likeness');
  const larger = near([picture('s', { width: 8000, height: 6000 }), filed('l')], [link('s', 'l')]);
  assertEquals([larger.bulk, larger.flags], [false, ['staged-larger']]);
});

Deno.test('only files alike to the one kept go; one alike to another of the set stays', () => {
  // One small version between two shots it resembles alike.
  const files = [picture('a'), picture('b', { size: 900 }), picture('s', small)];
  const rules = near(files, [link('a', 's', { score: 0.98 }), link('b', 's')]);
  assertEquals([rules.keep, rules.discard, rules.flags, rules.score], ['a', ['s'], ['several-originals'], 0.98]);
  assertEquals([...rules.scores], [['s', 0.98]]);
  const chosen = near(files, [link('a', 's', { score: 0.98 }), link('b', 's')], { chosen: 'b' });
  assertEquals([chosen.keep, chosen.discard, chosen.reasons.map((reason) => reason.rule)], ['b', ['s'], ['chosen']]);
});

Deno.test('several library photos a small one could come from are for a person, unless it is shown to be of one', () => {
  const files = [picture('s', small), filed('l'), filed('m')];
  const unsure = near(files, [link('s', 'l', { score: 0.98 }), link('s', 'm')]);
  assertEquals([unsure.keep, unsure.bulk, unsure.flags, unsure.blocked], ['l', false, ['several-originals'], 'needs-review']);
  const sure = near(files, [link('s', 'l', { score: 0.98, capture: true }), link('s', 'm')]);
  assertEquals([sure.keep, sure.bulk, sure.flags], ['l', true, []]);
  const chosen = near(files, [link('s', 'l', { score: 0.98 }), link('s', 'm')], { chosen: 'm' });
  assertEquals([chosen.keep, chosen.discard, chosen.reasons.map((reason) => reason.rule)], ['m', ['s'], ['chosen']], 'a person says which of them it is of');
  const thumbnail = near([picture('s', small), filed('l'), filed('m', { width: 400, height: 300 })], [link('s', 'l'), link('s', 'm')]);
  assertEquals([thumbnail.bulk, thumbnail.flags], [true, []], 'a smaller library copy is no original of it');
});

Deno.test('a set of look-alikes says what makes all it drops lesser versions of the one kept', () => {
  const again = { size: 400 };
  assertEquals(near([picture('s', small), filed('l')], [link('s', 'l')]).lesser, 'smaller');
  assertEquals(near([picture('s', again), filed('l')], [link('s', 'l', { capture: true })]).lesser, 'recompressed');
  const both = near([picture('s', small), picture('t', again), filed('l')], [link('s', 'l'), link('t', 'l', { capture: true }), link('s', 't')]);
  assertEquals([both.lesser, both.discard, both.bulk], ['smaller', ['s', 't'], true]);
  // Between staged files it is said too, though a person resolves those.
  const staged = near([picture('a'), picture('s', small)], [link('a', 's')]);
  assertEquals([staged.keep, staged.lesser, staged.bulk, staged.blocked], ['a', 'smaller', false, 'needs-review']);
  const elsewhere = near([picture('s', small), picture('t', { ...small, inScope: false }), filed('l')], [link('s', 'l'), link('t', 'l')]);
  assertEquals([elsewhere.lesser, elsewhere.flags], ['smaller', ['outside-scope']], 'one that stays for another read is no reason to look');

  assertEquals(near([picture('s', small), filed('l')], [link('s', 'l', { score: 0.93 })]).lesser, undefined, 'not alike enough');
  assertEquals(near([picture('s', again), filed('l')], [link('s', 'l')]).lesser, undefined, 'not shown to be one capture');
  const oneBetter = near([picture('s', small), picture('b', { width: 8000, height: 6000 }), filed('l')], [link('s', 'l'), link('b', 'l'), link('b', 's')]);
  assertEquals([oneBetter.lesser, oneBetter.flags], [undefined, ['staged-larger']]);
  assertEquals(near([picture('s', small), filed('l'), filed('m')], [link('s', 'l', { score: 0.98 }), link('s', 'm')]).lesser, undefined, 'it could be of either');
});

Deno.test('a smaller version that alone knows when it was taken is for a person', () => {
  const dated = (staged: string | undefined, kept: string | undefined) =>
    near([picture('s', { ...small, takenAtSource: staged }), filed('l', { takenAtSource: kept })], [link('s', 'l')]);
  for (const source of ['camera', 'gps', 'sidecar']) {
    assertEquals([dated(source, undefined).lesser, dated(source, undefined).bulk], [undefined, false], source);
    assertEquals(dated(source, 'name').lesser, undefined, `${source} against a date read from the name`);
    assertEquals(dated(source, 'camera').lesser, 'smaller', `${source} against the camera's`);
  }
  assertEquals(dated('manual', undefined).lesser, 'smaller', 'the one kept gets a time somebody typed');
  assertEquals(dated('name', undefined).lesser, 'smaller', 'a date read from its name is no better');
  assertEquals(dated(undefined, undefined).lesser, 'smaller');
});

Deno.test("a copy's name is another file's with a mark", () => {
  const copies = [
    ['boat (1).jpg', 'boat.jpg'],
    ['boat(2).jpg', 'boat.jpg'],
    ['boat - Copy.jpg', 'boat.jpg'],
    ['boat copy.jpg', 'boat.jpg'],
    ['boat copy 3.jpg', 'boat.jpg'],
    ['boat - Copy (2).jpg', 'boat.jpg'],
    ['boat_1.jpg', 'boat.jpg'],
    ['Copy of boat.jpg', 'boat.jpg'],
    ['boat - kopia.jpg', 'boat.jpg'],
    ['Kopia av boat.jpg', 'boat.jpg'],
    ['IMG_0412 (1).JPG', 'img_0412.jpg'],
    ['photo-1 (1).jpg', 'photo-1.jpg'],
  ];
  for (const [copy, original] of copies) assertEquals([isCopyNameOf(copy, original), isCopyNameOf(original, copy)], [true, false], copy);
  const others = [
    ['boat.jpg', 'boat.jpg'],
    ['photo-1.jpg', 'photo-1 (1).jpg'],
    ['IMG_0412.jpg', 'IMG_0413.jpg'],
    ['IMG_04123.jpg', 'IMG_0412.jpg'],
    ['boathouse.jpg', 'boat.jpg'],
    ['IMG-20190614-WA0003.jpg', 'IMG_0412.jpg'],
  ];
  for (const [name, other] of others) assertEquals(isCopyNameOf(name, other), false, `${name} beside ${other}`);
});

Deno.test("how the names of one photo's files differ", () => {
  assertEquals(namesDiffer(['boat.jpg', 'boat.jpg']), 'same');
  assertEquals(namesDiffer(['IMG_0412.JPG', 'img_0412.jpg']), 'same', 'letter case is no difference');
  assertEquals(namesDiffer(['boat.jpg', 'boat (1).jpg', 'boat (2).jpg']), 'marked');
  assertEquals(namesDiffer(['boat (1).jpg', 'boat (2).jpg']), 'other', 'neither is the name the other was copied from');
  assertEquals(namesDiffer(['boat.jpg', 'boat (1).jpg', 'IMG_0412.jpg']), 'other');
});
