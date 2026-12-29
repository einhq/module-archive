/**
 * When two files are one picture or recording in other bytes, and when they are two shots
 * (`@archive/media/near-duplicates`): the likeness floor, the clocks that tell two moments apart,
 * what shows one picture to be a version of another, edits and animations, the keyframe vote, recordings by chromaprint and length, and ranking with
 * the hub guard.
 */
import {
  cosine,
  displaySize,
  keyframeVote,
  lengthWindow,
  NEAR,
  type NearFacts,
  nearPictures,
  nearRecordings,
  nearVideos,
  oneCapture,
  parseVector,
  rankPeers,
  sameCapture,
  sameLength,
} from '@archive/media/near-duplicates';
import { assertAlmostEquals, assertEquals } from '@std/assert';

const photo = (id: string, facts: Partial<NearFacts> = {}): NearFacts => ({
  id,
  mimetype: 'image/jpeg',
  width: 4000,
  height: 3000,
  takenAtUtc: '2021-07-04T10:15:30Z',
  takenAtSource: 'camera',
  name: `${id}.jpg`,
  ...facts,
});

/** A photo scaled down to 2000×1500. */
const half = { width: 2000, height: 1500 };
/** What a messenger sends: smaller, and with no capture time. */
const sent = { ...half, takenAtSource: undefined, takenAtUtc: undefined };
/** The camera's own reading in a file's metadata. */
const reading = (at: string, written = '') => ({ reading: { at, written } });

Deno.test('a downscaled re-encode is one picture; one less alike is not', () => {
  assertEquals(nearPictures(photo('a'), photo('b', half), 0.97), true);
  assertEquals(nearPictures(photo('a'), photo('b', sent), NEAR.image), true, 'the floor is inclusive');
  assertEquals(nearPictures(photo('a'), photo('b', sent), 0.94), false);
});

Deno.test('a picture of another shape is a crop, not a version', () => {
  assertEquals(nearPictures(photo('a'), photo('b', { ...sent, width: 1500, height: 1500 }), 0.97), false);
  assertEquals(nearPictures(photo('a'), photo('b', { ...sent, width: 1500, height: 2000 }), 0.97), false);
  assertEquals(nearPictures(photo('a'), photo('b', { ...sent, width: 640, height: 476 }), 0.97), true, 'a side rounded to whole blocks');
  assertEquals(nearPictures(photo('a'), photo('b', { ...sent, width: undefined, height: undefined }), 0.97), true, 'a size not known yet says nothing');
});

Deno.test('capture times a second or more apart from one kind of clock are two shots', () => {
  const later = photo('b', { ...half, takenAtUtc: '2021-07-04T10:15:32Z' });
  assertEquals(nearPictures(photo('a'), later, 0.99), false);
  // GPS against the camera's clock: not compared, as two clocks may disagree.
  assertEquals(nearPictures(photo('a'), { ...later, takenAtSource: 'gps' }, 0.97), true);
  // A copy that lost its time (an app's re-save named by date) is still one picture.
  assertEquals(nearPictures(photo('a'), photo('b', { ...half, takenAtSource: 'name', takenAtUtc: '2021-07-04T00:00:00Z' }), 0.97), true);
});

Deno.test("the camera's own readings are compared whatever source the capture times came from", () => {
  // Google Takeout: its instant placed the camera's clock, so the time's source is the sidecar.
  const first = photo('a', { takenAtSource: 'sidecar', takenAtUtc: '2021-07-04T10:15:30Z', ...reading('2021-07-04T12:15:30') });
  const second = { ...sent, takenAtSource: 'sidecar', takenAtUtc: '2021-07-04T10:15:50Z' };
  assertEquals(nearPictures(first, photo('b', { ...second, ...reading('2021-07-04T12:15:50') }), 0.97), false, 'twenty seconds apart');
  assertEquals(nearPictures(first, photo('b', { ...second, ...reading('2021-07-04T12:15:30') }), 0.97), true, 'one reading, whatever the instants');
  // A receiver that kept its last fix gave two shots one instant.
  const fix = { takenAtSource: 'gps', takenAtUtc: '2021-07-04T10:00:00Z' };
  assertEquals(nearPictures(photo('a', { ...fix, ...reading('2021-07-04T12:15:30') }), photo('b', { ...half, ...fix, ...reading('2021-07-04T12:15:41') }), 0.97), false);
  // One reading written with its offset and without, or in UTC, is one moment by the instants.
  const local = photo('a', reading('2021-07-04T12:15:30', '+02:00'));
  assertEquals(nearPictures(local, photo('b', { ...half, ...reading('2021-07-04T10:15:30', 'Z') }), 0.97), true);
  assertEquals(nearPictures(local, photo('b', { ...half, takenAtUtc: '2021-07-04T10:15:34Z', ...reading('2021-07-04T10:15:34', 'Z') }), 0.97), false);
});

Deno.test('one reading of the camera clock made into two instants by two time zones is one moment', () => {
  // The library's copy knew the trip's zone (+01:00); the staged one was placed in the archive's (+02:00).
  const library = photo('a', { takenAtUtc: '2014-04-25T11:48:38Z', clock: '2014-04-25T12:48:38' });
  const staged = photo('b', { ...half, takenAtUtc: '2014-04-25T10:48:38Z', clock: '2014-04-25T12:48:38' });
  assertEquals(nearPictures(library, staged, 0.99), true);
  assertEquals(nearPictures(library, { ...staged, clock: '2014-04-25T12:48:40' }, 0.99), false, 'readings apart too: two shots');
  assertEquals(nearPictures(library, { ...staged, clock: '2014-04-25' }, 0.99), false, 'a reading to the day says nothing');
});

Deno.test('two files of one size, both timed, are one picture only when shown to be one capture', () => {
  assertEquals(nearPictures(photo('a'), photo('b'), 0.99), false, 'one second and nothing more: perhaps a burst');
  assertEquals(nearPictures(photo('a', { subSecond: '21' }), photo('b', { subSecond: '21' }), 0.97), true, 'one fraction of the second');
  assertEquals(nearPictures(photo('a', { subSecond: '21' }), photo('b', { subSecond: '210' }), 0.97), true, 'the same fraction, longer');
  assertEquals(nearPictures(photo('a', { subSecond: '21' }), photo('b', { subSecond: '48' }), 0.99), false, 'two fractions: a burst');
  assertEquals(nearPictures(photo('a', { subSecond: '00' }), photo('b', { subSecond: '00' }), 0.99), false, 'zeros may be written for every frame');
  assertEquals(nearPictures(photo('a', { name: 'IMG_0001.jpg' }), photo('b', { name: 'IMG_0001(1).JPG' }), 0.97), true, 'one name');
  assertEquals(nearPictures(photo('a', { name: 'IMG_0001.jpg' }), photo('b', { name: 'IMG_0001-2.jpg' }), 0.97), false, 'a number a burst gives its frames');
  assertEquals(nearPictures(photo('a', { subSecond: '21' }), photo('b', { subSecond: '21' }), 0.9), false, 'one capture still needs the likeness floor');
  assertEquals(nearPictures(photo('a', { subSecond: '21' }), photo('b', { ...half, subSecond: '48' }), 0.99), false, 'a smaller copy of the next frame');
  assertEquals([oneCapture(photo('a'), photo('b')), oneCapture(photo('a', { subSecond: '21' }), photo('b', { ...half, subSecond: '21' }))], [false, true]);
  assertEquals(oneCapture(photo('a', { name: 'x.jpg' }), photo('b', { ...sent, name: 'x.jpg' })), false, 'one name and no time says nothing');
});

Deno.test('an edit is no version of its original: by its name, or by the program that wrote it', () => {
  const pairs: [string, string, boolean][] = [
    ['IMG_0001.jpg', 'IMG_0001-edited.jpg', true],
    ['IMG_0001-redigerad(1).jpg', 'IMG_0001.jpg', true],
    ['IMG_0001.HEIC', 'IMG_E0001.jpg', true],
    ['IMG_0001.jpg', 'IMG_0001(1).jpg', false],
    ['IMG_0001.jpg', 'IMG_0002-edited.jpg', false],
  ];
  for (const [a, b, edit] of pairs) {
    const one = photo('a', { subSecond: '21', name: a });
    const two = photo('b', { subSecond: '21', name: b });
    assertEquals([nearPictures(one, two, 0.99), nearPictures(two, one, 0.99)], [!edit, !edit], `${a} and ${b}`);
  }
  const one = { subSecond: '21', name: 'IMG_0001.jpg' };
  assertEquals(nearPictures(photo('a', one), photo('b', { ...one, name: 'IMG_0001-edited.jpg' }), 0.99), false);
  assertEquals(nearPictures(photo('a', { ...one, software: 'Camera 14' }), photo('b', { ...one, software: 'Darkroom 3' }), 0.99), false);
  assertEquals(nearPictures(photo('a', { ...one, software: 'Camera 14' }), photo('b', { ...one, software: 'Camera 14' }), 0.99), true);
  assertEquals(
    nearPictures(photo('a', { ...one, software: 'Camera 14' }), photo('b', { ...one, ...half, software: 'Album export' }), 0.99),
    true,
    'scaled down on its way out',
  );
});

Deno.test('an animation is no version of the photos it was made of', () => {
  const animation = photo('b', { ...sent, mimetype: 'image/gif', frames: 5 });
  assertEquals(nearPictures(photo('a'), animation, 0.99), false);
  assertEquals(nearPictures(photo('a', { ...animation, id: 'a', width: 1000, height: 750 }), animation, 0.99), true, 'as many frames');
  assertEquals(nearPictures(photo('a'), { ...animation, frames: 'several' }, 0.99), false);
  assertEquals(nearPictures(photo('a'), { ...animation, frames: undefined }, 0.99), true, 'a GIF of one frame is a still');
});

Deno.test('a video is alike another when most keyframes match and the lengths agree', () => {
  // Eight keyframes, each unlike the others; the other video has some of them, and the rest turned away.
  const frames = Array.from({ length: 8 }, (_, i) => Array.from({ length: 8 }, (_, j) => (i === j ? 1 : 0)));
  const away = (frame: number[]) => frame.map((value) => -value);
  const seven = [...frames.slice(0, 7), away(frames[7])];
  const five = [...frames.slice(0, 5), ...frames.slice(5).map(away)];
  assertEquals(keyframeVote(frames, seven).share >= NEAR.keyframeShare, true, '7 of 8');
  assertEquals(keyframeVote(frames, five).share >= NEAR.keyframeShare, false, '5 of 8');
  const clip = { id: 'v', mimetype: 'video/mp4', duration: 60 };
  assertEquals(nearVideos(clip, { ...clip, id: 'w', duration: 60.8 }, keyframeVote(frames, seven)), true);
  assertEquals(nearVideos(clip, { ...clip, id: 'w', duration: 67 }, keyframeVote(frames, seven)), false, 'seven seconds more: another cut');
  assertEquals([sameLength(100, 101.9), sameLength(100, 103), sameLength(undefined, 3)], [true, false, true]);
});

Deno.test('a recording is alike another when the chromaprints match and the lengths agree', () => {
  const memo = (id: string, facts: Partial<NearFacts> = {}): NearFacts => ({ id, mimetype: 'audio/mp4', duration: 37, ...facts });
  assertEquals(nearRecordings(memo('a'), memo('b', { duration: 37.6 }), 0.9), true);
  assertEquals(nearRecordings(memo('a'), memo('b'), NEAR.audio), true, 'the floor is inclusive');
  assertEquals(nearRecordings(memo('a'), memo('b'), 0.69), false);
  assertEquals(nearRecordings(memo('a'), memo('b', { duration: 42 }), 0.95), false, 'five seconds more is another recording');
  const timed = { takenAtSource: 'camera', takenAtUtc: '2021-07-04T10:15:30Z' };
  assertEquals(nearRecordings(memo('a', timed), memo('b', { ...timed, takenAtUtc: '2021-07-04T10:20:00Z' }), 0.95), false, 'recorded at two moments');
});

Deno.test('the lengths a recording is compared with are those sameLength allows, both ways', () => {
  for (const duration of [3, 37, 50, 600]) {
    const { from, to } = lengthWindow(duration);
    assertEquals([sameLength(duration, from + 1e-9), sameLength(duration, to - 1e-9)], [true, true], `${duration} s`);
    assertEquals([sameLength(duration, from - 0.01), sameLength(duration, to + 0.01)], [false, false], `${duration} s`);
  }
});

Deno.test('a camera RAW is a look-alike of nothing, and one capture is told by its fraction and camera', () => {
  const raws: Partial<NearFacts>[] = [{ mimetype: 'image/x-canon-cr2' }, { mimetype: 'image/tiff', name: 'IMG_0001.CR2' }];
  for (const raw of raws) {
    for (const other of [half, sent, { subSecond: '21' }, raw]) {
      const [one, two] = [photo('a', { subSecond: '21', ...raw }), photo('b', other)];
      assertEquals([nearPictures(one, two, 1), nearPictures(two, one, 1)], [false, false]);
    }
  }
  const camera = { subSecond: '21', model: 'Camera A' };
  assertEquals([sameCapture(camera, camera), sameCapture(camera, { subSecond: '210' })], [true, true]);
  for (const other of [{ ...camera, model: 'Camera B' }, { ...camera, subSecond: '48' }, { model: 'Camera A' }]) assertEquals(sameCapture(camera, other), false);
  assertEquals(sameCapture({ subSecond: '00' }, { subSecond: '00' }), false);
});

Deno.test('look-alikes rank by likeness then id, at most 29; thirty or more make a hub', () => {
  const matches = Array.from({ length: 29 }, (_, i) => ({ id: `id${String(i).padStart(2, '0')}`, score: 0.8 }));
  const ranked = rankPeers([{ id: 'zz', score: 0.99 }, ...matches.slice(0, 28)]);
  assertEquals([ranked.hub, ranked.peers.length, ranked.peers[0].id, ranked.peers[1].id], [false, 29, 'zz', 'id00']);
  assertEquals(rankPeers([...matches, { id: 'last', score: 0.9 }]), { peers: [], hub: true });
});

Deno.test('vectors, cosines and display sizes', () => {
  assertEquals(parseVector(new TextEncoder().encode('[0.5,-0.25,1]')), [0.5, -0.25, 1]);
  assertEquals(parseVector(new TextEncoder().encode('not a vector')), undefined);
  assertAlmostEquals(cosine([1, 0], [1, 1]), Math.SQRT1_2);
  assertEquals(cosine([0, 0], [1, 1]), 0);
  assertEquals(displaySize(4000, 3000, 90), { width: 3000, height: 4000 });
  assertEquals(displaySize(4000, 3000, 0), { width: 4000, height: 3000 });
});
