import { monthLabel } from '@ein/ui/lib';
import type { FaceDates, PersonFace } from '@archive/people/api';

type FaceGroup = {
  /** `YYYY-MM`, a year where no month is known, or empty for undated faces. */
  key: string;
  label: string;
  faces: PersonFace[];
  /** Where the group starts in the list. */
  start: number;
  /** The same month as the group before, split at a seam: it gets no header of its own. */
  continued: boolean;
};

/**
 * A time-ordered list of faces cut into months. A face in `seams` also starts a group, so that
 * faces prepended in front of it leave its grid as it was.
 */
export function groupByMonth(faces: PersonFace[], seams: ReadonlySet<string>): FaceGroup[] {
  const groups: FaceGroup[] = [];
  faces.forEach((face, start) => {
    const key = face.date?.slice(0, 7) ?? '';
    const last = groups.at(-1);
    if (last?.key === key && !seams.has(face.facePath)) {
      last.faces.push(face);
      return;
    }
    const label = key.length === 7 ? monthLabel(key) : key || 'Undated';
    groups.push({ key, label, faces: [face], start, continued: last?.key === key });
  });
  return groups;
}

/** The date counts with these faces taken out, dropping what is left empty. */
export function withoutDates(dates: FaceDates, gone: PersonFace[]): FaceDates {
  const taken = (matches: (date: string) => boolean) => gone.filter((face) => face.date && matches(face.date)).length;
  const left = <T extends { count: number }>(buckets: T[], matches: (bucket: T, date: string) => boolean): T[] =>
    buckets.map((bucket) => ({ ...bucket, count: bucket.count - taken((date) => matches(bucket, date)) })).filter((bucket) => bucket.count > 0);
  return {
    years: left(dates.years, (bucket, date) => Number(date.slice(0, 4)) === bucket.year),
    months: left(dates.months, (bucket, date) => date.slice(0, 7) === bucket.key),
    days: left(dates.days, (bucket, date) => date === bucket.key),
  };
}
