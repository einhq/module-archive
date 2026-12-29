/** How the Sort tab's cameras card names and gathers the pictures that name no camera, and what it leaves out once answered. */
import type { FolderScanResult, UnnamedMedia } from '@archive/camera/api';
import { assertEquals, assertNotEquals } from '@std/assert';
import { afterScan, type Answered, leftOf, takeoutLabel, unnamedKey, unnamedLabel, unnamedRows, withAnswered, withoutAnswered } from '../camera-rows.ts';

const CATEGORY = '/home/anna/staging/files/inbox';

Deno.test('a group is named by its folder below the category, an upload folder by its day', () => {
  const label = (folder: string) => unnamedLabel(CATEGORY, { folder, paths: [] }).folder;
  assertEquals(label(CATEGORY), 'The category itself');
  assertEquals(label(`${CATEGORY}/1975/summer`), '1975 / summer');
  assertEquals(label(`${CATEGORY}/upload-2026-10-16`), 'Uploaded 2026-10-16');
  assertEquals(label(`${CATEGORY}/upload-2026-10-16/trip`), 'Uploaded 2026-10-16 / trip');
});

Deno.test('one folder with two sources is two groups, each saying where it came from', () => {
  const messaging = { folder: CATEGORY, source: 'messaging' as const, paths: [] };
  assertEquals(unnamedLabel(CATEGORY, messaging).source, 'from a messenger');
  assertEquals(unnamedLabel(CATEGORY, { folder: CATEGORY, paths: [] }).source, undefined);
  assertNotEquals(unnamedKey(messaging), unnamedKey({ folder: CATEGORY, paths: [] }));
});

Deno.test("the folders of a Google Photos export are one row, at the head, each named below the export's folder", () => {
  const google = `${CATEGORY}/upload-2026-10-16/Takeout/Google Photos`;
  const group = (folder: string, takeout: boolean, source?: UnnamedMedia['source']): UnnamedMedia => ({
    folder,
    ...(source ? { source } : {}),
    ...(takeout ? { takeout: true } : {}),
    paths: [`${folder}/a.jpg`],
  });
  const trip = group(`${CATEGORY}/trip`, false);
  const album = group(`${google}/Day at the sea`, true, 'google-photos');
  const year = group(`${google}/Photos from 2021`, true, 'google-photos');
  const sent = group(`${google}/Photos from 2021`, true, 'messaging');

  assertEquals(unnamedRows([trip, album, year, sent]), [{ kind: 'takeout', groups: [album, year, sent], base: google }, { kind: 'folder', group: trip }]);
  assertEquals([album, year, sent].map((each) => takeoutLabel(google, each)), [
    { folder: 'Day at the sea', source: 'from Google Photos' },
    { folder: 'Photos from 2021', source: 'from Google Photos' },
    { folder: 'Photos from 2021', source: 'from a messenger' },
  ]);
  assertEquals(unnamedRows([trip, album]), [{ kind: 'folder', group: trip }, { kind: 'folder', group: album }], 'one group is a row of its own');
  // Both in one folder: that folder holds them, and names them.
  assertEquals(unnamedRows([year, sent]), [{ kind: 'takeout', groups: [year, sent], base: year.folder }]);
  assertEquals(takeoutLabel(year.folder, year).folder, 'Photos from 2021');
  // Two exports, uploaded on two days: the category holds them.
  const other = group(`${CATEGORY}/upload-2026-10-17/Takeout/Google Photos/Photos from 2020`, true);
  const [row] = unnamedRows([year, other]);
  assertEquals(row.kind === 'takeout' && [row.base, takeoutLabel(row.base, other).folder], [CATEGORY, 'Uploaded 2026-10-17 / Takeout / Google Photos / Photos from 2020']);
});

Deno.test('a file answered for is off the list until a scan begun after the answer has it right', () => {
  const found: FolderScanResult = {
    within: CATEGORY,
    registered: 1,
    matched: 0,
    proposals: [{ suggestedName: 'Exempel Zoom 3', files: 2, paths: ['/a.jpg', '/b.jpg'] }],
    unnamed: [{ folder: CATEGORY, paths: ['/c.jpg'] }, { folder: `${CATEGORY}/trip`, paths: ['/d.jpg', '/e.jpg'] }],
  };
  const left = (answered: Answered) => {
    const { proposals, unnamed } = leftOf(found, answered);
    return [...proposals, ...unnamed].map((row) => row.paths);
  };
  const none: Answered = new Map();
  assertEquals(left(none), [['/a.jpg', '/b.jpg'], ['/c.jpg'], ['/d.jpg', '/e.jpg']]);

  // Being written while the third scan runs, which may or may not have seen it.
  const writing = withAnswered(none, ['/c.jpg', '/d.jpg'], Infinity);
  assertEquals(left(writing), [['/a.jpg', '/b.jpg'], ['/e.jpg']], 'a row with nothing left goes');
  assertEquals(left(afterScan(writing, 3)), left(writing));
  // Written before the fourth began: that one says how it is.
  const written = withAnswered(writing, ['/c.jpg', '/d.jpg'], 4);
  assertEquals(left(afterScan(written, 3)), left(writing));
  assertEquals(afterScan(written, 4).size, 0);

  assertEquals(left(withoutAnswered(written, ['/c.jpg'])), [['/a.jpg', '/b.jpg'], ['/c.jpg'], ['/e.jpg']], 'asked about again');
});
