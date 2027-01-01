/** face-time: what the time between two photos does to a face's vote. */
import { assertAlmostEquals, assertEquals } from '@std/assert';
import { takenYears, voteInTime } from '@archive/media/face-time';

Deno.test('takenYears: a date in years, unknown when missing or only rough', () => {
  assertEquals(takenYears({ takenAt: '2020-01-01T10:00:00' }), 2020);
  assertEquals(takenYears({ takenAt: '2020' }), 2020.5);
  assertEquals(takenYears({}), undefined);
  assertEquals(takenYears({ takenAt: '2020-01-01', takenAtQualifier: 'about' }), undefined);
});

Deno.test('voteInTime: near in time a fainter likeness votes', () => {
  assertAlmostEquals(voteInTime(0.51, 2020, 2018.5).threshold, 0.45);
  assertEquals(voteInTime(0.51, 2020, 2017).threshold, 0.51);
  assertEquals(voteInTime(0.51, 2020, undefined).threshold, 0.51);
});

Deno.test("voteInTime: a child's face fades fastest, and none to nothing", () => {
  const child = voteInTime(0.51, 2020, 2018, { born: '2016-01-01' }).weight;
  const adult = voteInTime(0.51, 2020, 2018, { born: '1970-01-01' }).weight;
  assertEquals(child < adult, true);
  assertEquals(voteInTime(0.51, 2020, 2018).weight, adult, 'without a birth date as a grown person');
  assertEquals(voteInTime(0.51, 2020, 1960, { born: '1955-01-01' }).weight, 0.3);
});

Deno.test('voteInTime: without a date for the photo every neighbour votes alike', () => {
  assertEquals(voteInTime(0.51, undefined, 1960, { born: '1955-01-01' }), { threshold: 0.51, weight: 1 });
});
