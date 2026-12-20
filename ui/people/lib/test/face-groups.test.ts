import { assertEquals } from '@std/assert';
import type { PersonFace } from '@archive/people/api';
import { groupByMonth, withoutDates } from '../face-groups.ts';

const face = (facePath: string, date?: string): PersonFace => ({ facePath, date, hasFace: true, confidence: 1 });

const faces = [face('a', '2020-05-02'), face('b', '2020-05-01'), face('c', '2019'), face('d')];

Deno.test('faces are grouped by month, and a seam splits one without a second header', () => {
  const shape = (seams: string[]) => groupByMonth(faces, new Set(seams)).map((g) => [g.key, g.start, g.faces.length, g.continued]);
  assertEquals(shape([]), [['2020-05', 0, 2, false], ['2019', 2, 1, false], ['', 3, 1, false]]);
  assertEquals(shape(['b']), [['2020-05', 0, 1, false], ['2020-05', 1, 1, true], ['2019', 2, 1, false], ['', 3, 1, false]]);
});

Deno.test('faces taken away leave the date counts', () => {
  const dates = {
    years: [{ year: 2020, count: 2 }, { year: 2019, count: 1 }],
    months: [{ key: '2020-05', count: 2 }, { key: '2019', count: 1 }],
    days: [{ key: '2020-05-02', count: 1 }, { key: '2020-05-01', count: 1 }],
  };
  assertEquals(withoutDates(dates, [faces[0], faces[2], faces[3]]), {
    years: [{ year: 2020, count: 1 }],
    months: [{ key: '2020-05', count: 1 }],
    days: [{ key: '2020-05-01', count: 1 }],
  });
});
