import { assertEquals } from '@std/assert';
import { bringBack, choiceFromParams, chooseFrom, highlightsCommand, leaveOut, paramsFromChoice, periodName } from '../highlights.ts';

const plain = { period: '2025', owners: [], staging: false, exclude: [], include: [] };

Deno.test('the page opens on the last year that is over or nearly so', () => {
  const opened = (now: string) => choiceFromParams(new URLSearchParams('period=soon&count=0'), new Date(now));
  assertEquals(opened('2026-01-15T12:00:00'), plain);
  assertEquals(opened('2025-12-15T12:00:00'), plain);
});

Deno.test('a choice comes back from the address as it was, and is asked for in full', () => {
  const choice = { period: '2025-07', owners: ['/p/Anna', "/p/O'Hara"], count: 40, staging: true, exclude: ['/a/Move & paint'], include: ['/a/Wake'] };
  assertEquals(choiceFromParams(new URLSearchParams(paramsFromChoice(choice).toString())), choice);
  assertEquals(
    highlightsCommand(choice),
    `highlights '2025-07' --owner='/p/Anna' --owner='/p/O'\\''Hara' --count=40 --staging --exclude='/a/Move & paint' --include='/a/Wake'`,
  );
});

Deno.test('an event left out comes back, whatever named it', () => {
  const without = leaveOut({ ...plain, include: ['/a/Wake'] }, '/a/Wake');
  assertEquals([without.exclude, without.include], [['/a/Wake'], []]);
  const back = bringBack({ ...without, exclude: ['/a/Wake', '/a/Wake/1.jpg', '/a/Move'] }, { path: '/a/Wake', asked: ['/a/Wake', '/a/Wake/1.jpg'] });
  assertEquals([back.exclude, back.include], [['/a/Move'], ['/a/Wake']]);
});

Deno.test('other people keep what was said of albums, not of events known by a picture', () => {
  const choice = { ...plain, exclude: ['/archive/albums/Move', '/archive/albums/All/1.jpg'], include: ['/archive/albums/Wake'] };
  assertEquals(chooseFrom(choice, { owners: ['/p/Anna'] }), { ...choice, owners: ['/p/Anna'], exclude: ['/archive/albums/Move'] });
});

Deno.test('a period by its name', () => {
  assertEquals(['2025', '2025-07', '2025-07-04'].map(periodName), ['2025', 'July 2025', '4 July 2025']);
});
