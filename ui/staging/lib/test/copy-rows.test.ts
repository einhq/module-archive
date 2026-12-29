import type { DuplicateFolder, DuplicateFolders, DuplicateFolderSet, DuplicateLibraryFolder, DuplicateSet } from '@archive/media/api';
import { assertEquals } from '@std/assert';
import {
  alongsideLine,
  canKeepIn,
  copiesLeft,
  copiesLine,
  copyRows,
  fateLine,
  type InboxRow,
  inboxTitle,
  libraryAlbums,
  libraryLine,
  type LibraryRow,
  namedLike,
  NO_CHOICE,
  peekKeys,
  photoTitle,
  removeLabel,
  removePlan,
  removes,
  type RowChoice,
} from '../copy-rows.ts';
import { CATEGORY, copies, filed, member, SCOPE } from './sets-fixture.ts';

const keys = (count: number, from = 0) => Array.from({ length: count }, (_, i) => `exact:${from + i}`);
const folder = (below: string, files: number, more: Partial<DuplicateFolder> = {}): DuplicateFolder => ({
  path: `${SCOPE}/${below}`,
  files,
  sample: 'IMG_0674.JPG',
  named: false,
  inScope: true,
  ...more,
});
const inboxRow = (more: Partial<DuplicateFolderSet>): InboxRow =>
  copyRows({ library: [], inbox: [{ keys: keys(33), files: 66, bytes: 100_000_000, names: 'same', folders: [], ...more }] } as unknown as DuplicateFolders).inbox[0];
const libraryRow = (more: Partial<DuplicateLibraryFolder>): LibraryRow =>
  copyRows({
    library: [{
      path: `${SCOPE}/old-phone/Camera`,
      keys: keys(60),
      files: 60,
      holds: 72,
      bytes: 20_000_000,
      albums: [{ path: '/archive/albums/lake', name: 'Lake weekend', files: 60 }],
      ...more,
    }],
    inbox: [],
  } as unknown as DuplicateFolders).library[0];

const [spring, year] = [folder('Harbour spring', 33, { named: true }), folder('Photos from 2019', 33)];
const twice = inboxRow({ folders: [spring, year] });
/** The photos of `sets` are left out, what is kept being in `keepIn`. */
const without = (sets: DuplicateSet[], keepIn?: string): RowChoice => ({ ...(keepIn ? { keepIn } : {}), out: new Map(sets.map((set) => [set.key, set])) });
const photo = (n: number, ...below: string[]) =>
  copies(String(n), { key: `exact:${n}`, staged: below.map((each, at) => member(`${n}-${at}`, { path: `${SCOPE}/${each}/${n}.jpg` })), reclaimableBytes: 3_000_000 });

Deno.test('photos in two folders are one row, and what its button says is what goes', () => {
  assertEquals(inboxTitle(twice), '33 photos in two folders, under the same names');
  assertEquals([removes(twice, NO_CHOICE), removeLabel(CATEGORY, twice, NO_CHOICE)], [33, 'Remove 33 from Photos from 2019']);
  assertEquals([fateLine(twice, spring, NO_CHOICE), fateLine(twice, year, NO_CHOICE)], ['Kept here, so Sort can suggest the album', '33 to the trash']);
  const { doing, done, calls, files } = removePlan(CATEGORY, twice, NO_CHOICE);
  assertEquals([doing, done(33), files], ['Removing 33 from Photos from 2019', '33 copies removed, kept in Harbour spring', 33]);
  assertEquals(calls, [`staging dedupe '${SCOPE}' ${keys(33).map((key) => `'${key}'`).join(' ')} --keep-in '${SCOPE}/Harbour spring'`]);

  const other: RowChoice = { ...NO_CHOICE, keepIn: year.path };
  assertEquals([removeLabel(CATEGORY, twice, other), fateLine(twice, year, other), fateLine(twice, spring, other)], [
    'Remove 33 from Harbour spring',
    'Kept here',
    '33 to the trash',
  ]);
});

Deno.test('photos left out stay, and are counted out of what goes', () => {
  const choice = without([photo(3, 'Harbour spring', 'Photos from 2019'), photo(5, 'Harbour spring', 'Photos from 2019')]);
  assertEquals([removes(twice, choice), fateLine(twice, year, choice), fateLine(twice, spring, choice)], [31, '31 to the trash', 'Kept here, so Sort can suggest the album']);
  const { calls, done, files } = removePlan(CATEGORY, twice, choice);
  assertEquals([calls[0].includes("'exact:3'"), calls[0].includes("'exact:4'"), files], [false, true, 31]);
  assertEquals(done(31), '31 copies removed, kept in Harbour spring. 2 photos left out stay');
  assertEquals(copiesLeft([{ row: twice, choice, decided: true }]), { files: 2, bytes: 6_000_000 });
  assertEquals(copiesLeft([{ row: twice, choice, decided: false }, { row: libraryRow({}), choice: NO_CHOICE, decided: true }]), { files: 33, bytes: 100_000_000 });
});

Deno.test('three folders, one of them named otherwise and one in another category', () => {
  const desk = folder('Desktop', 33, { sample: 'IMG_0674 (1).JPG' });
  const row = inboxRow({ files: 99, names: 'other', folders: [spring, year, desk] });
  assertEquals([inboxTitle(row), removeLabel(CATEGORY, row, NO_CHOICE), namedLike(row, desk)], [
    '33 photos in three folders',
    'Remove 66 from the other two',
    'named like IMG_0674 (1).JPG',
  ]);
  assertEquals(namedLike(twice, year), undefined);

  const phone = { ...folder('', 33), path: '/home/anna/staging/files/phone/Camera', inScope: false };
  const apart = inboxRow({ files: 33, folders: [spring, phone] });
  assertEquals([canKeepIn(apart, spring), canKeepIn(apart, phone)], [false, true]);
  const kept: RowChoice = { ...NO_CHOICE, keepIn: phone.path };
  assertEquals([removes(apart, kept), fateLine(apart, phone, kept), fateLine(apart, spring, kept)], [33, 'Kept here, in another category', '33 to the trash']);
  assertEquals(removePlan(CATEGORY, apart, kept).done(33), '33 copies removed, kept in Camera');
});

Deno.test('copies beside each other in one folder say which of them stays', () => {
  const marked = inboxRow({ keys: keys(4), files: 8, names: 'marked', folders: [folder('Pictures/2012', 8)] });
  assertEquals([inboxTitle(marked), alongsideLine(marked), removeLabel(CATEGORY, marked, NO_CHOICE)], [
    '4 photos twice in one folder',
    'The ones without a mark such as (1) in the name are kept',
    'Remove the 4 marked copies',
  ]);
  assertEquals(removePlan(CATEGORY, marked, NO_CHOICE).done(4), '4 copies removed from 2012');
  const plain = inboxRow({ keys: keys(4), files: 9, names: 'other', folders: [folder('Pictures/2012', 9)] });
  assertEquals([inboxTitle(plain), alongsideLine(plain), removeLabel(CATEGORY, plain, NO_CHOICE)], [
    '4 photos more than once in one folder',
    'Of each, the one that arrived first is kept',
    'Remove 5',
  ]);
  assertEquals(marked.id === plain.id, false, 'two rows of one folder are told apart');
});

Deno.test('photos the library has are a row for each folder they are staged in, naming the albums', () => {
  const row = libraryRow({});
  assertEquals([libraryLine(row), removeLabel(CATEGORY, row, NO_CHOICE)], ['60 of its 72 files are in the library', 'Remove 60']);
  assertEquals([libraryLine(libraryRow({ holds: 60 })), libraryLine(libraryRow({ files: 1, holds: 1 }))], [
    'All 60 files are in the library',
    'Its one file is in the library',
  ]);
  const plan = removePlan(CATEGORY, row, without([copies('7', { existing: [filed('7')], staged: [member('7-0', { path: `${SCOPE}/old-phone/Camera/7.jpg` })] })]));
  assertEquals([plan.doing, plan.done(59), plan.files], ['Removing 59 from Camera', '59 copies removed from Camera. 1 photo left out stays', 59]);
  assertEquals(plan.calls[0].endsWith(`--from '${SCOPE}/old-phone/Camera'`), true);
  const albums = ['Lake', 'Boston', 'London', 'Paris', 'Rome'].map((name, at) => ({ path: `/archive/albums/${name}`, name, files: 11 - at }));
  assertEquals(libraryAlbums(libraryRow({ albums })), { named: albums.slice(0, 3), rest: '2 more albums and 15 in no album' });
  assertEquals(libraryAlbums(row).rest, null);
});

Deno.test('what the copies take up is said, and that nothing is lost with them', () => {
  assertEquals(copiesLine({ files: 202, bytes: 41_500_000 }), 'take up 39.6 MB. Each is byte for byte the file that is kept, so removing them loses nothing.');
  assertEquals(copiesLine({ files: 1, bytes: 1_048_576 }), 'takes up 1.0 MB. It is byte for byte the file that is kept, so removing it loses nothing.');
});

Deno.test('a row is shown by photos spread over it, each named by its files and its album', () => {
  assertEquals([peekKeys(twice), peekKeys(inboxRow({ keys: keys(1), folders: [spring, year] }))], [['exact:0', 'exact:11', 'exact:22'], ['exact:0']]);
  assertEquals(
    photoTitle(copies('a', { existing: [filed('IMG_1')], staged: [member('b', { path: `${SCOPE}/Boston (1).jpg` })] })),
    'IMG_1.jpg, also named Boston (1).jpg, in Lake weekend',
  );
  assertEquals(photoTitle(photo(1, 'x', 'y')), '1.jpg');
});
