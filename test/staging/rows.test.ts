/**
 * A suggested group's row and details offer only the candidates the reader can see that are at
 * least `OFFERED_MIN_P` likely: Add to existing lists them, and its button counts them.
 */
import type { StagingAlbumRef, StagingMatchCandidate } from '@archive/staging/api';
import { groupDetailOf, type GroupRowAttrs, matchedAlbumIds, OFFERED_MIN_P, stagingRowOf } from '@archive/staging/rows';
import { assertEquals } from '@std/assert';

const ref = (id: string): StagingAlbumRef => ({ id, path: `/home/anna/albums/${id}`, title: id, ownership: { mode: 0o644, uid: 1000, gid: 1000 }, writable: true });

const candidate = (albumId: string, score: number): StagingMatchCandidate => ({ albumId, score, margin: 0, reasons: [], evidence: {}, writable: true });

const attrs = (candidates: StagingMatchCandidate[]): GroupRowAttrs => ({
  autoAlbum: { memberKey: 'k', memberCount: 10, generatedAt: '2026-11-25T00:00:00Z', generatedBy: 'test' },
  stagingMatches: {
    computedAt: '2026-11-25T00:00:00Z',
    memberKey: 'k',
    model: 'm',
    proposal: 'existing' as const,
    confidence: 'medium' as const,
    newAlbum: 0,
    visual: false,
    candidates,
  },
});

Deno.test('candidates below the floor are neither listed nor counted', () => {
  const group = attrs([candidate('summer', 0.81), candidate('beach', OFFERED_MIN_P), candidate('garden', 0.02)]);
  const refs = new Map(['summer', 'beach', 'garden'].map((id) => [id, ref(id)]));
  assertEquals(groupDetailOf(group, refs).candidates.map((each) => each.album.id), ['summer', 'beach']);
  assertEquals(stagingRowOf(group, refs)?.candidates, 2);
});

Deno.test('a group whose candidates are all unlikely offers none, though its best match stays its top', () => {
  const group = attrs([candidate('summer', 0.3), candidate('garden', 0.02)]);
  const refs = new Map(['summer', 'garden'].map((id) => [id, ref(id)]));
  assertEquals(groupDetailOf(group, refs).candidates, []);
  const row = stagingRowOf(group, refs);
  assertEquals(row?.candidates, undefined);
  assertEquals(row?.top?.album.id, 'summer');
});

Deno.test('an album the reader cannot see is not offered, however likely', () => {
  const group = attrs([candidate('hidden', 0.9), candidate('summer', 0.6)]);
  const refs = new Map([['summer', ref('summer')]]);
  assertEquals(groupDetailOf(group, refs).candidates.map((each) => each.album.id), ['summer']);
  assertEquals(stagingRowOf(group, refs)?.candidates, 1);
});

Deno.test('a hidden album joins the choice for a reader who sees it, and is nowhere for one who does not', () => {
  const near = (albumId: string, score: number, margin = 0): StagingMatchCandidate => ({ ...candidate(albumId, score), margin, evidence: { time: 0.9 } });
  const plain = attrs([near('summer', 0.6, 0.6), { ...near('theirs', 0.5), writable: false }]);
  plain.stagingMatches!.newAlbum = 0.4;
  plain.stagingMatches!.days = [{ day: '2019-06-01', albumId: 'summer', score: 0.6, files: 2 }];
  const group: GroupRowAttrs = {
    ...plain,
    stagingMatches: {
      ...plain.stagingMatches!,
      hidden: {
        candidates: [near('secret', 0.75)],
        days: [{ day: '2019-06-01', albumId: 'secret', score: 0.55, files: 2 }, { day: '2019-06-02', albumId: 'secret', score: 0.9, files: 1 }],
      },
    },
  };
  assertEquals(matchedAlbumIds(group), ['summer', 'theirs', 'secret']);

  const others = new Map(['summer', 'theirs'].map((id) => [id, { ...ref(id), writable: id !== 'theirs' }]));
  assertEquals(stagingRowOf(group, others), stagingRowOf(plain, others));
  assertEquals(groupDetailOf(group, others), groupDetailOf(plain, others));

  // Odds of 3 to the choice's 1: three quarters are its, and the rest share what is left.
  const row = stagingRowOf(group, new Map([...others, ['secret', ref('secret')]]))!;
  assertEquals([row.top?.album.id, row.top?.p, row.matchNew, row.matchConfidence], ['secret', 0.75, 0.08, 'medium']);
  assertEquals(row.partsMatched, { parts: 2, files: 3 });
  const dated = { ...group, autoAlbum: { ...group.autoAlbum!, dayCounts: [['2019-06-01', 2]] as [string, number][] } };
  assertEquals(groupDetailOf(dated, new Map([...others, ['secret', ref('secret')]])).parts[0].match?.album.id, 'secret', 'more likely than all else that day');
});

Deno.test('an album the reader may only look at makes a new one less sure, and no more', () => {
  const group = attrs([candidate('own', 0.1), { ...candidate('theirs', 0.98), writable: false }]);
  group.stagingMatches!.newAlbum = 0.9;
  const own = ref('own');
  assertEquals(stagingRowOf(group, new Map([['own', own], ['theirs', { ...ref('theirs'), writable: false }]]))?.matchNew, 0.018);
  assertEquals(stagingRowOf(group, new Map([['own', own]]))?.matchNew, 0.9);
});

Deno.test('an album hidden or gone since the match leaves the choice, telling nothing', () => {
  const near = (albumId: string, score: number): StagingMatchCandidate => ({ ...candidate(albumId, score), evidence: { time: 0.9 } });
  const group = attrs([near('secret', 0.8), near('summer', 0.12)]);
  group.stagingMatches!.newAlbum = 0.08;
  const row = stagingRowOf(group, new Map([['summer', ref('summer')]]))!;
  assertEquals([row.top?.album.id, row.top?.p, row.matchNew, row.matchConfidence], ['summer', 0.6, 0.4, 'medium']);
  assertEquals(stagingRowOf(attrs([near('secret', 1)]), new Map())?.matchNew, 1);
});
