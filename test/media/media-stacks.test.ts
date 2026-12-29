/** What a person chose about an album's stacks: carried to the album its photos go to (`carryMediaStacks`), and said of the photo that takes another's place (`replaceInMediaStacks`). */
import { assertEquals } from '@std/assert';
import {
  type AlbumMediaStacks,
  carryMediaStacks,
  MEDIA_STACKS_ATTR,
  type MediaStackGroup,
  mediaStackSource,
  parseAlbumMediaStacks,
  replaceInMediaStacks,
} from '@archive/media/media-stacks';

const manifest = (groups: MediaStackGroup[], excludedIds: string[] = []): AlbumMediaStacks => ({
  version: 1,
  threshold: 0.75,
  maxGapSeconds: 10,
  sourceSignature: 'signed',
  computedAt: '2026-10-18T00:00:00Z',
  excludedIds,
  groups,
});

/** Carry from an album holding `held` with `from` to one with `into`, and read the answer as an album's attrs are read. */
const carry = (from: AlbumMediaStacks, held: string[], arriving: string[], into?: AlbumMediaStacks) => {
  const source = mediaStackSource({ [MEDIA_STACKS_ATTR]: from }, held);
  const carried = carryMediaStacks(into, source ? [source] : [], new Set(arriving));
  if (!carried) return undefined;
  const { groups, excludedIds } = parseAlbumMediaStacks(carried)!;
  return { groups, excludedIds };
};

const manual: MediaStackGroup = { frontId: 'b', memberIds: ['a', 'b', 'c'], manual: true };

Deno.test('a hand-made stack, a chosen front and a photo kept apart come along; a stack similarity found does not', () => {
  const fronted = { frontId: 'e', memberIds: ['d', 'e'] };
  const found = { frontId: 'f', memberIds: ['f', 'g'] };
  const ids = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
  assertEquals(carry(manifest([manual, fronted, found], ['h']), ids, ids), { groups: [manual, fronted], excludedIds: ['h'] });
  assertEquals(carry(manifest([found]), ids, ids), undefined);
});

Deno.test('a stack comes along only whole, of what its album still held', () => {
  assertEquals(carry(manifest([manual]), ['a', 'b', 'c', 'x'], ['a', 'b']), undefined);
  assertEquals(carry(manifest([manual]), ['a', 'c'], ['a', 'c']), { groups: [{ frontId: 'a', memberIds: ['a', 'c'], manual: true }], excludedIds: [] });
});

Deno.test('the album that takes them keeps its own stacks, and gives way about the photos that arrive', () => {
  const own: MediaStackGroup = { frontId: 'x', memberIds: ['x', 'y'], manual: true };
  const stale: MediaStackGroup = { frontId: 'a', memberIds: ['a', 'z', 'v'], manual: true };
  const into = manifest([own, stale], ['b', 'w']);
  assertEquals(carry(manifest([manual]), ['a', 'b', 'c'], ['a', 'b', 'c'], into), {
    groups: [own, { frontId: 'z', memberIds: ['z', 'v'], manual: true }, manual],
    excludedIds: ['w'],
  });
});

Deno.test('a photo that takes the place of another is in its stacks, in front where that was, and apart where that was kept so', () => {
  const found = { frontId: 'd', memberIds: ['d', 'e'] };
  const stacks = manifest([manual, found], ['b', 'h']);
  const { groups, excludedIds, sourceSignature } = replaceInMediaStacks(stacks, 'b', 'n')!;
  assertEquals({ groups, excludedIds, sourceSignature }, {
    groups: [{ frontId: 'n', memberIds: ['a', 'n', 'c'], manual: true }, found],
    excludedIds: ['h', 'n'],
    sourceSignature: '',
  });
  assertEquals(replaceInMediaStacks(stacks, 'x', 'n'), undefined);
});

Deno.test('one that was in the album too leaves the stacks it was in for those of the one it replaces', () => {
  const [pair, more]: MediaStackGroup[] = [{ frontId: 'n', memberIds: ['n', 'x'] }, { frontId: 'n', memberIds: ['n', 'y', 'z'] }];
  const { groups, excludedIds } = replaceInMediaStacks(manifest([manual, pair, more], ['n']), 'a', 'n')!;
  assertEquals({ groups, excludedIds }, {
    groups: [{ frontId: 'b', memberIds: ['n', 'b', 'c'], manual: true }, { frontId: 'y', memberIds: ['y', 'z'] }],
    excludedIds: [],
  });
});
