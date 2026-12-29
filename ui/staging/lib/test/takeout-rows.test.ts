/** What the Google albums tab says of an export's albums, the commands it decides on them with, and which rows a late answer may not bring back. */
import type { TakeoutAlbum, TakeoutAlbumFiled } from '@archive/staging/api';
import { assertEquals } from '@std/assert';
import {
  addCommand,
  appendRows,
  createChunks,
  createCommand,
  filedWords,
  filingHint,
  hasPhotos,
  ignoreCommands,
  listCommand,
  rowOf,
  stillListed,
  whereabouts,
} from '../takeout-rows.ts';

const CATEGORY = '/home/anna/staging/files/google-photos';
const album = (title: string, counts: Partial<Pick<TakeoutAlbum, 'staged' | 'library' | 'missing'>>): TakeoutAlbum => {
  const { staged = 0, library = 0, missing = 0 } = counts;
  return {
    id: title,
    path: `${CATEGORY}/Takeout/Google Photos/${title}`,
    category: 'google-photos',
    title,
    photos: staged + library + missing,
    staged,
    library,
    missing,
    sample: [],
  };
};

Deno.test('a row says where the photos of its album are', () => {
  assertEquals(whereabouts(album('Lake', { staged: 30, library: 12 })), '42 photos: 30 in staging, 12 in the library');
  assertEquals(whereabouts(album('Lake', { staged: 1 })), '1 photo in staging');
  assertEquals(whereabouts(album('Lake', { library: 1200 })), '1,200 photos in the library');
  assertEquals(whereabouts(album('Lake', { staged: 3, missing: 1 })), '4 photos: 3 in staging, 1 no longer here');
  assertEquals([hasPhotos(album('Lake', { missing: 4 })), hasPhotos(album('Lake', { library: 1 }))], [false, true]);
});

Deno.test('the dialog says which photos move and which stay', () => {
  assertEquals(filingHint(album('Lake', { staged: 3 })), 'The photos leave staging for the new album.');
  assertEquals(filingHint(album('Lake', { library: 3 })), 'The photos stay where they are in the library, and are in the new album too.');
  assertEquals(
    filingHint(album('Lake', { staged: 3, library: 3 })),
    'The photos in staging move to the new album. Those in the library stay where they are, and are in it too.',
  );
});

Deno.test('the message says what was filed and what was linked', () => {
  const filed = (counts: Partial<TakeoutAlbumFiled>) =>
    filedWords({
      ok: true,
      dryRun: false,
      journal: [],
      albums: [{ path: '', album: null, journal: null, filed: 0, linked: 0, already: 0, missing: 0, failed: [], ...counts }],
    }, 'Lake');
  assertEquals(filed({ filed: 30, linked: 12 }), '30 photos filed and 12 from the library linked in “Lake”');
  assertEquals(filed({ filed: 1 }), '1 photo filed in “Lake”');
  assertEquals(filed({ linked: 12 }), '12 photos from the library linked in “Lake”');
  assertEquals(filed({ already: 12 }), '“Lake” has all of its photos already');
});

Deno.test('an album is decided on by its folder, with its name quoted', () => {
  const { path } = album("Anna's trip", {});
  const quoted = `'${CATEGORY}/Takeout/Google Photos/Anna'\\''s trip'`;
  assertEquals(createCommand(path), `takeout-album create ${quoted}`);
  assertEquals(createCommand(path, { name: 'Lake trip', access: 'private' }), `takeout-album create ${quoted} --name 'Lake trip' --access private`);
  assertEquals(addCommand(path, '/archive/albums/Lake'), `takeout-album add ${quoted} '/archive/albums/Lake'`);
  const [lake, sea] = [rowOf(album('Lake', { staged: 3 })), rowOf(album('Sea', { library: 2 }))];
  assertEquals(createChunks([lake, sea], 'unshared').map(({ command, groups, decides, files }) => [command.endsWith("' --access unshared"), groups, decides, files]), [
    [true, [lake], 1, 3],
    [true, [sea], 1, 2],
  ]);
});

Deno.test('many albums are ignored, and brought back, some at a time', () => {
  const paths = Array.from({ length: 51 }, (_, i) => `/a/${i}`);
  const commands = ignoreCommands(paths, true);
  assertEquals(commands.map((command) => command.split(' ').length), [2 + 50 + 1, 2 + 1 + 1]);
  assertEquals(commands[1], "takeout-album ignore '/a/50' --off");
  assertEquals(ignoreCommands(['/a/1']), ["takeout-album ignore '/a/1'"]);
});

Deno.test('the list is read a page at a time, and again as long as it was', () => {
  assertEquals(listCommand('/s', 'open', null), "takeout-album list '/s' --limit 25");
  assertEquals(listCommand('/s', 'ignored', 'c1', 75), "takeout-album list '/s' --ignored --limit 25 --cursor 'c1'");
  assertEquals([listCommand('/s', 'open', null, 75), listCommand('/s', 'open', null, 900)], ["takeout-album list '/s' --limit 75", "takeout-album list '/s' --limit 200"]);
});

Deno.test('a read begun before an album left the list does not bring it back, a later one may', () => {
  const [lake, sea] = [rowOf(album('Lake', { staged: 3 })), rowOf(album('Sea', { library: 2 }))];
  const gone = new Map([[lake.name, 2]]);
  assertEquals(stillListed([lake, sea], gone, 2), [sea]);
  assertEquals(stillListed([lake, sea], gone, 3), [lake, sea]);
  assertEquals(appendRows([lake], [lake, sea]), [lake, sea]);
});
