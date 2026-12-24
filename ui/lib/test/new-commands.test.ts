import { assertEquals, assertThrows } from '@std/assert';
import { cameraChanges, EMPTY } from '../../camera/lib/camera-changes.ts';
import { shapeCommands } from '../../location/lib/shape-commands.ts';
import { draftFor, personUpdateCommand } from '../../people/lib/person-draft.ts';

Deno.test('a new camera is given only what was filled in', () => {
  const named = { ...EMPTY, name: 'Canon' };
  assertEquals(cameraChanges(named, named), []);
  assertEquals(cameraChanges(named, { ...named, make: 'Canon', digitizer: true, clockOffset: '-5m', clockFrom: '2017' }), [
    "--make 'Canon'",
    '--digitizer',
    "--clock-offset='-5m'",
    "--clock-from='2017'",
  ]);
});

Deno.test('a location is put at a circle, a point or an outline', () => {
  const drawn = "geocode-location '/l/Home' --drawn";
  assertEquals(shapeCommands('/l/Home', { lat: 1, lng: 2 }), ["position-set '/l/Home/position' --lat=1 --lng=2", drawn]);
  assertEquals(shapeCommands('/l/Home', { lat: 1, lng: 2, radius: 30.4 })[0], "position-set '/l/Home/position' --lat=1 --lng=2 --radius=30");
  const ring = [{ lat: 0, lng: 0 }, { lat: 0, lng: 1 }, { lat: 1, lng: 1 }];
  assertEquals(shapeCommands('/l/Home', { lat: 1, lng: 2, polygon: ring })[0], `position-set '/l/Home/position' --polygon '${JSON.stringify(ring)}'`);
});

Deno.test("a person's facts are written whole, and half a contact is refused", () => {
  const draft = { ...draftFor({}), name: 'Ada' };
  assertEquals(personUpdateCommand('/p/Ada', draft).startsWith("person-update '/p/Ada' --name='Ada' --fullname=''"), true);
  assertThrows(() => personUpdateCommand('/p/Ada', { ...draft, contacts: [{ type: 'Email', data: '' }] }), Error, 'both a type');
  assertThrows(() => personUpdateCommand('/p/Ada', { ...draft, name: ' ' }), Error, 'a name');
});
