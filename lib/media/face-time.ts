/**
 * What the time between two photos says of two faces in them. A face changes with the years, a
 * child's fastest: photos close in time show a person more alike than photos far apart, so a
 * neighbour near in time may vote from a lower likeness, and one from long ago counts for less.
 *
 * Measured on an archive's people-tagged faces, each decided from earlier photos only (EIN-2737):
 * faces recognised went from 87 % to 91 % at 0 to 2 years old, 81 % to 84 % at 3 to 6, 83 % to
 * 87 % at 7 to 12 and 80 % to 85 % among adults, and strangers joined a named person no more often,
 * which they did with the same lower likeness asked whatever the time between the photos.
 */
import type { BornAttrs, TakenAttrs } from '@archive/people/before-birth';

/** Photos at most this many years apart are near in time. */
const NEAR_YEARS = 2;

/** How much less alike than the vote threshold a face near in time may be and still vote. */
const NEAR_ALLOWANCE = 0.06;

/**
 * How much closer than anybody else's the nearest face somebody tagged must be when it is less
 * alike than the vote threshold: small children who are hardly seen, asleep or under a sun hat,
 * look faintly like their brothers and sisters as well (EIN-2737).
 */
export const FAINT_LEAD = 0.03;

/** The years over which the vote of a child's face falls to 1/e, and that of a grown person's. */
const CHILD_FADE_YEARS = 2;
const ADULT_FADE_YEARS = 10;
const ADULT_AGE = 18;

/** The least a vote fades to, however long ago. */
const LEAST_WEIGHT = 0.3;

/** How far apart photos count as when it is not known when the neighbour's was taken. */
const UNKNOWN_YEARS = 5;

const DATE = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?/;

/** A date as years with a fraction; the middle of the year or month when it names no more. */
const yearsOf = (date: unknown, qualifier: unknown): number | undefined => {
  const match = typeof date === 'string' ? DATE.exec(date) : null;
  if (!match || (typeof qualifier === 'string' && qualifier !== '')) return undefined;
  const month = match[2] ? Number(match[2]) - 1 : 6;
  const day = match[3] ? Number(match[3]) - 1 : match[2] ? 15 : 0;
  return Number(match[1]) + month / 12 + day / 365;
};

/** When a photo was taken, in years; undefined when that is unknown or only roughly known. */
export const takenYears = ({ takenAt, takenAtQualifier }: TakenAttrs): number | undefined => yearsOf(takenAt, takenAtQualifier);

/** The lowest vote threshold any neighbour may have: what a search for voters asks for. */
export const lowestVoteThreshold = (voteThreshold: number): number => voteThreshold - NEAR_ALLOWANCE;

/**
 * From which likeness a neighbour votes, and how much its vote counts, for a face in a photo taken
 * at `taken`. Without a date for that photo every neighbour votes alike.
 */
export const voteInTime = (
  voteThreshold: number,
  taken: number | undefined,
  neighbourTaken: number | undefined,
  person: BornAttrs = {},
): { threshold: number; weight: number } => {
  if (taken === undefined) return { threshold: voteThreshold, weight: 1 };
  const apart = neighbourTaken === undefined ? UNKNOWN_YEARS : Math.abs(taken - neighbourTaken);
  const born = yearsOf(person.born, person.bornQualifier);
  const child = born !== undefined && neighbourTaken !== undefined && neighbourTaken - born < ADULT_AGE;
  return {
    threshold: apart <= NEAR_YEARS ? lowestVoteThreshold(voteThreshold) : voteThreshold,
    weight: Math.max(LEAST_WEIGHT, Math.exp(-apart / (child ? CHILD_FADE_YEARS : ADULT_FADE_YEARS))),
  };
};
