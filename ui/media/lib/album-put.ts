import { isStagedPath } from '@archive/staging/paths';
import { countOf } from '@ein/ui/lib';

/**
 * How files are put in an album: `add` links library files; `move` is the same command with staged
 * files among them, which leave staging for the album; `link` links the staged ones too.
 */
export type AlbumPut = 'add' | 'move' | 'link';

/** What each way is called on its button and in the picker, and its icon. */
export const ALBUM_PUTS: Record<AlbumPut, { label: string; title: string; icon: string }> = {
  add: { label: 'Add to album', title: 'Add to an album', icon: 'library-plus' },
  move: { label: 'Move to album', title: 'Move to an album', icon: 'folder-share' },
  link: { label: 'Link to album', title: 'Link to an album', icon: 'link' },
};

/** The ways offered for `paths`: `add` for library files alone, `move` and `link` once one is staged. */
export const albumPutsFor = (paths: readonly string[]): AlbumPut[] => paths.some(isStagedPath) ? ['move', 'link'] : ['add'];

/** What becomes of `paths` in a new album, as its dialog says under the name. */
export const newAlbumHint = (put: AlbumPut, paths: readonly string[]): string => {
  if (put === 'link') return 'The files stay where they are, and the album links to them.';
  if (put === 'add') return 'The files stay where they are, with the access they have, and the album links to them.';
  return paths.every(isStagedPath)
    ? 'The files leave staging for the new album, and get its access.'
    : 'The files in staging leave it for the new album, and get its access. The others are linked.';
};

/** What the picker says will happen to the staged files among `paths`; undefined when none is. */
export const noteOf = (put: AlbumPut, paths: readonly string[]): string | undefined => {
  const staged = paths.filter(isStagedPath).length;
  if (staged === 0) return undefined;
  if (put === 'link') return 'Files in staging stay there. Others with access to the album do not see them until they are filed.';
  const others = paths.length - staged;
  return `${countOf(staged, 'file moves', 'files move')} out of staging into the album, shared as the album is.${
    others > 0 ? ` ${countOf(others, 'file is linked and stays where it is', 'files are linked and stay where they are')}.` : ''
  }`;
};
