import type { UnnamedMedia } from '@archive/camera/api';
import { isUploadFolder } from '@archive/staging/paths';
import { dirOf } from './folders.ts';

/** What a group of pictures naming no camera came from, in words after "from". */
const SOURCES: Record<NonNullable<UnnamedMedia['source']>, string> = {
  'google-photos': 'Google Photos',
  scans: 'a scanner',
  phone: 'a phone',
  camera: 'a camera',
  messaging: 'a messenger',
  screenshots: 'screenshots',
};

/** What tells one group of `camera-scan --within`'s `unnamed` from another: its folder and its source. */
export const unnamedKey = (group: UnnamedMedia): string => `${group.source ?? ''}:${group.folder}`;

/**
 * How a group is written in the category at `categoryPath`: its folder's path below it, an upload
 * folder by its day ("Uploaded 2026-10-16"), and where it came from when its names say.
 */
export const unnamedLabel = (categoryPath: string, group: UnnamedMedia): { folder: string; source?: string } => {
  const segments = (dirOf(categoryPath, group.folder) ?? group.folder).split('/').filter(Boolean);
  const [first, ...rest] = segments;
  const folder = first === undefined
    ? 'The category itself'
    : isUploadFolder(first)
    ? [`Uploaded ${first.slice('upload-'.length)}`, ...rest].join(' / ')
    : segments.join(' / ');
  return { folder, ...(group.source ? { source: `from ${SOURCES[group.source]}` } : {}) };
};
