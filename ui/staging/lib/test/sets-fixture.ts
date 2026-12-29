/** Invented sets of copies and look-alikes, for the tests of what the pages say of them and run. */
import type { DuplicateMember, DuplicateSet } from '@archive/media/api';

export const SCOPE = '/home/anna/staging/files/inbox';

/** The category the sets are in, as the pages name its folders. */
export const CATEGORY = { path: SCOPE, label: 'Inbox' };

/** A staged file at `<below>/<id>.jpg` in the category, as a camera makes one. */
export const member = (id: string, more: Partial<DuplicateMember> = {}): DuplicateMember => {
  const path = more.path ?? `${SCOPE}/${id}.jpg`;
  return {
    id,
    path,
    name: path.slice(path.lastIndexOf('/') + 1),
    mimetype: 'image/jpeg',
    width: 4000,
    height: 3000,
    size: 3_000_000,
    takenAt: '2021-07-04T12:15:30',
    takenAtSource: 'camera',
    place: 'inbox',
    inScope: true,
    previewPath: path,
    thumbnails: true,
    carries: [],
    copies: [],
    ...more,
  };
};

/** One in the library, in the album Lake weekend. */
export const filed = (id: string, more: Partial<DuplicateMember> = {}): DuplicateMember =>
  member(id, {
    path: `/archive/albums/lake/${id}.jpg`,
    place: 'library',
    inScope: false,
    album: { path: '/archive/albums/lake', name: 'Lake weekend' },
    replaceable: true,
    ...more,
  });

/** What a messenger makes of a photo: smaller, with no date. */
export const SENT = { width: 1600, height: 1200, size: 300_000, takenAt: undefined, takenAtSource: undefined };

const empty = { discard: [], staged: [], existing: [], reasons: [], carries: [], reclaimableBytes: 0, flags: [], bulk: true };

/** A set of exact copies of `keep`. */
export const copies = (keep: string, more: Partial<DuplicateSet> = {}): DuplicateSet => ({
  key: `exact:${keep}`,
  kind: 'exact',
  where: more.existing ? 'library' : 'inbox',
  keep,
  ...empty,
  ...more,
});

/** A set of look-alikes, those of `alike` in twos, which keeps `keep`. */
export const near = (keep: string, files: DuplicateMember[], alike: [string, string][], more: Partial<DuplicateSet> = {}): DuplicateSet => {
  const members = files.map((file) => ({ ...file, alike: alike.flatMap(([a, b]) => a === file.id ? [b] : b === file.id ? [a] : []) }));
  const [staged, existing] = [members.filter((file) => file.place === 'inbox'), members.filter((file) => file.place === 'library')];
  const discard = staged.filter((file) => file.inScope && file.id !== keep && file.alike.includes(keep)).map((file) => file.id);
  return { key: `near:${staged[0].id}`, kind: 'near', where: existing.length > 0 ? 'library' : 'inbox', keep, ...empty, discard, staged, existing, score: 0.97, ...more };
};
