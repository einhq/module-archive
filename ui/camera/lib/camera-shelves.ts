/** What the Cameras page starts with: the most used cameras, the ones used of late, and those of each maker. */

import { compareNames } from '@ein/ui/lib';
import type { CameraListEntry } from '@archive/camera/api';

type CameraShelf = { title: string; cameras: CameraListEntry[]; total?: number };

const MOST_USED = 12;
const MAKERS = 5;

/** A camera's maker as its name is written: `NIKON CORPORATION` is Nikon, and `HTC` stays. */
export const makerOf = ({ make, name }: Pick<CameraListEntry, 'make' | 'name'>): string => {
  const word = (make || name).trim().split(/\s+/)[0];
  return word.length > 3 && word === word.toLocaleUpperCase() ? word[0] + word.slice(1).toLocaleLowerCase() : word;
};

export const byUse = (a: CameraListEntry, b: CameraListEntry): number => (b.files ?? 0) - (a.files ?? 0) || compareNames(a.name, b.name);
export const byLatest = (a: CameraListEntry, b: CameraListEntry): number => (b.lastYear ?? 0) - (a.lastYear ?? 0) || byUse(a, b);

/** The years a camera took pictures in: `2009–2014`, or `2012`. */
export const cameraYears = ({ firstYear, lastYear }: Pick<CameraListEntry, 'firstYear' | 'lastYear'>): string | undefined =>
  firstYear === undefined ? undefined : firstYear === lastYear ? String(firstYear) : `${firstYear}–${lastYear}`;

export const cameraShelves = (cameras: readonly CameraListEntry[], thisYear: number): CameraShelf[] => {
  const used = cameras.filter((camera) => camera.files).toSorted(byUse);
  // The start of the last half decade that is some years back: 2020 until 2027, then 2025.
  const since = Math.floor((thisYear - 3) / 5) * 5;
  const makers = [...Map.groupBy(used, makerOf)].toSorted(([a, of], [b, others]) => others.length - of.length || compareNames(a, b)).slice(0, MAKERS);
  return [
    { title: 'Most used', cameras: used.slice(0, MOST_USED) },
    { title: `Used since ${since}`, cameras: used.filter((camera) => (camera.lastYear ?? 0) >= since).toSorted(byLatest) },
    ...makers.map(([title, cameras]) => ({ title, cameras, total: cameras.length })),
  ].filter((shelf) => shelf.cameras.length > 0);
};
