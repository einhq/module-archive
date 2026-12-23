import { assertEquals } from '@std/assert';
import { fileCount, foldedByFront, hasStack, withFolded } from '../group-stacks.ts';

const members = [
  { path: '/s/a.jpg' },
  { path: '/s/b1.jpg', front: '/s/b2.jpg' },
  { path: '/s/b2.jpg', stackCount: 3 },
  { path: '/s/b3.jpg', front: '/s/b2.jpg' },
  { path: '/s/c1.jpg', stackCount: 2 },
  { path: '/s/c2.jpg', front: '/s/c1.jpg' },
];

Deno.test('a day takes the photos folded under its fronts, and no other stack', () => {
  const folded = foldedByFront(members);
  assertEquals(withFolded(['/s/a.jpg', '/s/b2.jpg'], folded), ['/s/a.jpg', '/s/b2.jpg', '/s/b1.jpg', '/s/b3.jpg']);
  assertEquals(withFolded(['/s/a.jpg'], folded), ['/s/a.jpg']);
});

Deno.test('tiles count every photo of their stacks', () => {
  const tiles = members.filter((member) => member.front === undefined);
  assertEquals(hasStack(tiles), true);
  assertEquals(fileCount(tiles), members.length);
  assertEquals(hasStack([{ path: '/s/a.jpg' }]), false);
  assertEquals(fileCount([{ path: '/s/a.jpg' }]), 1);
});
