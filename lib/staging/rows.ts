/**
 * A suggested group as the pages and `staging accept` read it: the summary of its row
 * (`StagingRowInfo`, on `album list` and `album info`), and the details of `album info`
 * (`StagingGroupDetail`). Its stored matches count only while they are for its members as they
 * are now (`memberKey`); the albums they name are shown as the reader sees them, and an album the
 * reader cannot see is left out. A hidden album joins the others only for a reader who sees it
 * (`seenMatches`), so for anyone else the group reads as if there were none.
 */
import type { StagingAlbumRef, StagingDayMatch, StagingGroupDetail, StagingMatchCandidate, StagingMatches, StagingPartInfo, StagingRowInfo } from '@archive/staging/api';
import { type AutoAlbumMeta, isNameLocked } from '@archive/staging/auto-album';
import { withoutAlbum } from '@archive/staging/match';
import { chanceOf, oddsOf, round3, supportedBy, verdictAmong, withMargins } from '@archive/staging/model';

/** The attrs of a suggested group these read. */
export type GroupRowAttrs = {
  name?: string;
  autoAlbum?: AutoAlbumMeta;
  stagingMatches?: StagingMatches;
};

/** The group's matches, when they are for its members as they are now. */
export const currentMatches = (attrs: GroupRowAttrs): StagingMatches | undefined => {
  const matches = attrs.stagingMatches;
  return matches && attrs.autoAlbum && matches.memberKey === attrs.autoAlbum.memberKey ? matches : undefined;
};

/** The library albums the group's current matches name, by id: its candidates and its days', hidden ones too. */
export const matchedAlbumIds = (attrs: GroupRowAttrs): string[] => {
  const matches = currentMatches(attrs);
  const named = (of: { candidates: StagingMatchCandidate[]; days?: StagingDayMatch[] }) => [...of.candidates, ...of.days ?? []].map((each) => each.albumId);
  return matches ? [...new Set([...named(matches), ...matches.hidden ? named(matches.hidden) : []])] : [];
};

/**
 * The group's current matches as the reader of `refs` (by album id) has them. The hidden albums the
 * reader sees join the choice: every probability is shared out again, the albums that may be filed
 * into are ordered anew with their margins, and the verdict is taken again; a day with a hidden
 * match goes to it. An album the reader does not see (hidden, closed or gone since the match) leaves the
 * choice as a rejected one does.
 */
export const seenMatches = (attrs: GroupRowAttrs, refs: ReadonlyMap<string, StagingAlbumRef>): StagingMatches | undefined => {
  const all = currentMatches(attrs);
  if (!all) return undefined;
  const { hidden = { candidates: [] }, ...rest } = all;
  const unseen = [...rest.candidates, ...rest.days ?? []].map((each) => each.albumId).filter((albumId) => !refs.has(albumId));
  const stored = [...new Set(unseen)].reduce<StagingMatches>(withoutAlbum, rest);
  const joining = hidden.candidates.filter((candidate) => refs.has(candidate.albumId));
  const joiningDays = (hidden.days ?? []).filter((day) => refs.has(day.albumId));
  if (joining.length === 0 && joiningDays.length === 0) return stored;

  const total = 1 + joining.reduce((sum, candidate) => sum + oddsOf(candidate.score), 0);
  const files = [
    ...stored.candidates.filter((candidate) => candidate.writable).map((candidate) => ({ ...candidate, score: round3(candidate.score / total) })),
    ...joining.map((candidate) => ({ ...candidate, score: round3(oddsOf(candidate.score) / total) })),
  ].sort((a, b) => Number(supportedBy(b.evidence)) - Number(supportedBy(a.evidence)) || b.score - a.score);
  const candidates = [
    ...withMargins(files),
    ...stored.candidates.filter((candidate) => !candidate.writable).map((candidate) => ({ ...candidate, score: round3(chanceOf(oddsOf(candidate.score) / total)) })),
  ];
  const days = new Map((stored.days ?? []).map((day) => [day.day, day]));
  // A hidden day is kept only when it is likelier than all else together, so it is that day's best.
  for (const day of joiningDays) days.set(day.day, day);
  return {
    ...stored,
    ...verdictAmong(candidates),
    newAlbum: round3(stored.newAlbum / total),
    candidates,
    ...(stored.days || joiningDays.length > 0 ? { days: [...days.values()] } : {}),
  };
};

/** How likely a candidate must be to be offered in Add to existing and counted on its button. */
export const OFFERED_MIN_P = 0.5;

/** The candidates the reader can see (`refs`, by album id) and likely enough to offer, best first. */
const offeredOf = (matches: StagingMatches | undefined, refs: ReadonlyMap<string, StagingAlbumRef>) =>
  (matches?.candidates ?? []).filter((candidate) => refs.has(candidate.albumId) && candidate.score >= OFFERED_MIN_P);

/**
 * What staging decides a suggested group by, beside its card: its key, kind and summary, its
 * best match the reader can see (`refs`, by album id), and how many of its candidates are offered
 * (`offeredOf`).
 */
export const stagingRowOf = (attrs: GroupRowAttrs, refs: ReadonlyMap<string, StagingAlbumRef>): StagingRowInfo | undefined => {
  const auto = attrs.autoAlbum;
  if (!auto?.memberKey) return undefined;
  const matches = seenMatches(attrs, refs);
  const top = matches?.candidates[0];
  const seen = offeredOf(matches, refs).length;
  // An album the reader may only look at takes nothing from the others, but where one fits a new album is less sure.
  const viewed = Math.max(0, ...(matches?.candidates ?? []).filter((candidate) => refs.get(candidate.albumId)?.writable === false).map((candidate) => candidate.score));
  const parts = (matches?.days ?? []).filter((day) => refs.get(day.albumId)?.writable);
  return {
    memberKey: auto.memberKey,
    ...(auto.kind ? { kind: auto.kind } : {}),
    ...(auto.precision ? { precision: auto.precision } : {}),
    ...(typeof auto.shots === 'number' ? { shots: auto.shots } : {}),
    ...(auto.significance?.reason ? { significance: auto.significance.reason } : {}),
    ...(auto.seed?.label ? { seed: auto.seed.label } : {}),
    ...(isNameLocked(attrs) ? { named: true as const } : {}),
    ...(matches
      ? {
        matchedAt: matches.computedAt,
        matchConfidence: matches.confidence,
        matchNew: round3(matches.newAlbum * (1 - viewed)),
      }
      : {}),
    ...(top ? { top: { album: refs.get(top.albumId)!, p: top.score } } : {}),
    ...(seen > 0 ? { candidates: seen } : {}),
    ...(parts.length > 0 ? { partsMatched: { parts: parts.length, files: parts.reduce((sum, day) => sum + day.files, 0) } } : {}),
  };
};

/**
 * A group's parts and candidates as `album info` gives them: an Everyday lane's days with their
 * matches, or the parts an event or trip was rolled up from; the candidates offered
 * (`offeredOf`), best first.
 */
export const groupDetailOf = (attrs: GroupRowAttrs, refs: ReadonlyMap<string, StagingAlbumRef>): StagingGroupDetail => {
  const auto = attrs.autoAlbum;
  const matches = seenMatches(attrs, refs);
  const dayMatch = new Map((matches?.days ?? []).flatMap((day) => refs.has(day.albumId) ? [[day.day, { album: refs.get(day.albumId)!, p: day.score }] as const] : []));
  const parts: StagingPartInfo[] = auto?.dayCounts
    ? auto.dayCounts.map(([day, memberCount]) => ({ day, memberCount, ...(dayMatch.has(day) ? { match: dayMatch.get(day)! } : {}) }))
    : (auto?.parts ?? []).map((part) => ({ timeStart: part.timeStart, timeEnd: part.timeEnd, memberCount: part.memberCount }));
  return {
    parts,
    candidates: offeredOf(matches, refs).map((candidate) => ({
      album: refs.get(candidate.albumId)!,
      p: candidate.score,
      margin: candidate.margin,
      reasons: candidate.reasons,
      evidence: candidate.evidence,
    })),
    visual: matches?.visual ?? false,
  };
};
