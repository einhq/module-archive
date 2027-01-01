import { assertEquals } from '@std/assert';
import { albumPutsFor, newAlbumHint, noteOf } from '../album-put.ts';

const LIBRARY = '/archive/albums/lake/a.jpg';
const STAGED = '/home/anna/staging/files/inbox/b.jpg';

Deno.test('library files are added; a staged one among them offers a move and a link', () => {
  assertEquals(albumPutsFor([LIBRARY]), ['add']);
  assertEquals(albumPutsFor([]), ['add']);
  assertEquals(albumPutsFor([STAGED]), ['move', 'link']);
  assertEquals(albumPutsFor([LIBRARY, STAGED]), ['move', 'link']);
});

Deno.test('the picker says which files move and which are linked', () => {
  assertEquals(noteOf('add', [LIBRARY]), undefined);
  assertEquals(noteOf('move', [STAGED]), '1 file moves out of staging into the album, shared as the album is.');
  assertEquals(
    noteOf('move', [STAGED, LIBRARY, LIBRARY]),
    '1 file moves out of staging into the album, shared as the album is. 2 files are linked and stay where they are.',
  );
  assertEquals(noteOf('link', [STAGED]), 'Files in staging stay there. Others with access to the album do not see them until they are filed.');
});

Deno.test('a new album says what becomes of the files put in it', () => {
  assertEquals(newAlbumHint('move', [STAGED]), 'The files leave staging for the new album, and get its access.');
  assertEquals(newAlbumHint('move', [STAGED, LIBRARY]), 'The files in staging leave it for the new album, and get its access. The others are linked.');
  assertEquals(newAlbumHint('link', [STAGED]), 'The files stay where they are, and the album links to them.');
});
