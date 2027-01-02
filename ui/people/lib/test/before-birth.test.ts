import { assertEquals } from '@std/assert';
import { mergeMoved } from '../before-birth.ts';

const merged = { src: '/people/a', dst: '/people/b', dstName: 'Anna', faces: 0, voices: 0, beforeBirth: [] as string[], born: '2018-04-18' };

Deno.test('merge moved: nothing when every face stayed and no voice went', () => {
  assertEquals(mergeMoved({ ...merged, beforeBirth: ['early'] }), false);
  assertEquals(mergeMoved({ ...merged, beforeBirthUnseen: 1 }), false);
});

Deno.test('merge moved: some faces, or a voice alone, beside those that stayed', () => {
  assertEquals(mergeMoved({ ...merged, faces: 1, beforeBirth: ['early'] }), true);
  assertEquals(mergeMoved({ ...merged, voices: 1, beforeBirth: ['early'] }), true);
});

Deno.test('merge moved: a person folded in whole, even one holding nothing', () => {
  assertEquals(mergeMoved({ ...merged, faces: 3 }), true);
  assertEquals(mergeMoved(merged), true);
});
