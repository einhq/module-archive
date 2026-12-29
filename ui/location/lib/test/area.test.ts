import { assertEquals } from '@std/assert';
import { areaLine, areaOf } from '../area.ts';

const GEOCODED = '12, Storgatan, Centrum, Exempelstad, Exempelstads kommun, Exempellän, 123 45, Sverige';

Deno.test('a geocoded address says the part of town and the town', () => {
  assertEquals(areaOf({ name: 'Storgatan 12', displayName: GEOCODED, city: 'Exempelstad' }), { part: 'Centrum', town: 'Exempelstad' });
  assertEquals(areaOf({ name: 'Mormors hus', displayName: GEOCODED, city: 'Exempelstad' }), { part: 'Storgatan', town: 'Exempelstad' });
  assertEquals(
    areaOf({ name: 'Storgatan 12, Centrum', displayName: GEOCODED, city: 'Exempelstad' }),
    { part: undefined, town: 'Exempelstad' },
    'what the name says is left out',
  );
  assertEquals(areaOf({ name: 'Exempelstad kyrka', displayName: 'Exempelstad kyrka, Kyrkogatan, Exempelstad, Sverige', city: 'Exempelstad' }), {
    part: 'Kyrkogatan',
    town: undefined,
  });
});

Deno.test('a geocoded address whose town is not known is not guessed at', () => {
  assertEquals(areaOf({ name: 'Mormors hus', displayName: GEOCODED }), { part: 'Storgatan', town: undefined });
});

Deno.test('an address written by hand ends with the town', () => {
  assertEquals(areaOf({ name: 'Mormors hus', address: 'Storgatan 12\n123 45 Exempelstad' }), { town: 'Exempelstad' });
  assertEquals(areaOf({ name: 'Exempelstad', address: 'Exempelstad' }), { town: undefined });
  assertEquals(areaOf({ name: 'Mormors hus' }), { town: undefined });
});

Deno.test('the town gives way to what stands beside a long line', () => {
  const location = { name: 'Mormors hus', displayName: GEOCODED, city: 'Exempelstad' };
  assertEquals(areaLine(location), 'Storgatan, Exempelstad');
  assertEquals(areaLine(location, true), 'Storgatan');
  assertEquals(areaLine({ name: 'Mormors hus', address: 'Exempelstad' }, true), 'Exempelstad');
  assertEquals(areaLine({ name: 'Mormors hus' }), undefined);
});
