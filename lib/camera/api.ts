/**
 * What the camera area's commands answer with under `JSON_OUTPUT=1`, as types (`@archive/camera/api`),
 * and the values a camera's clip settings take.
 *
 * The UI and other modules import these instead of restating the shapes, and each command checks
 * its answer against them. Imports only other type-only files, so a browser can import it
 * without type-checking the module.
 */

import type { NodeOwnership } from '@ein/api';
import type { StagingSource } from '@archive/staging/api';
import type { TimelineEntry } from '@archive/timeline/api';

/**
 * What opens a clip of the stream of the device a camera links (its `clips`): a face, a face or
 * motion, or nothing. A face when it says nothing.
 */
export const CLIP_TRIGGERS = ['face', 'motion', 'off'] as const;
export type ClipTrigger = typeof CLIP_TRIGGERS[number];
/** How many days its clips are kept when it says nothing (`clipDays`); 0 keeps them. */
export const DEFAULT_CLIP_DAYS = 30;

/** A registered camera, as every camera command wants to see it. */
export type CameraEntry = {
  /** Node name under `/cameras` — the id the UI routes on. */
  id: string;
  path: string;
  name: string;
  make?: string;
  model?: string;
  serialNumber?: string;
  timezone?: string;
  digitizer?: boolean;
  quicktimeUtc?: boolean;
  description?: string;
  /** Who may change the camera. */
  ownership: NodeOwnership;
};

/** One camera of `camera-list`. */
export type CameraListEntry = CameraEntry & {
  /** Where the picture chosen for it is. */
  cover?: string;
  /** With `--count`: how many files of the library it took, and the years of the first and the last with a date. */
  files?: number;
  firstYear?: number;
  lastYear?: number;
};

/** `camera-timeline`: what happened with one camera, in the corpus-wide feed's entries. */
export type CameraTimeline = {
  /** The camera's path. */
  camera: string;
  name: string;
  entries: TimelineEntry[];
};

/**
 * One `--clock-offset` setting of a camera: its clock ran `seconds` ahead of the time in its zone,
 * behind when negative, from `from` (`YYYY-MM-DD`) on, or for all its pictures without it.
 */
export type ClockOffsetSetting = { seconds: number; from?: string };

/** What one camera's relink pass changed. `camera` is its path, so a sweep's rows identify themselves. */
export type RelinkResult = { camera: string; scanned: number; linked: number; retimed: number; skipped: number };

/** A camera the archive has seen in exif but nobody has registered. */
export type CameraProposal = {
  serialNumber?: string;
  make?: string;
  model?: string;
  /** Indexed files carrying this fingerprint. */
  files: number;
  /** What to call it, offered as the name when registering. */
  suggestedName: string;
  /**
   * A camera that is already registered under this name but carries none of
   * this fingerprint — the common case on an imported archive, where cameras
   * came across with a name and nothing to match on. Adopting beats registering
   * a second copy of the same camera.
   */
  existingPath?: string;
  existingName?: string;
  /** Who may change that camera, which is what giving it the fingerprint does. */
  existingOwnership?: NodeOwnership;
};

export type ScanResult = {
  registered: number;
  proposals: CameraProposal[];
  matched: number;
  truncated: boolean;
};

/**
 * Pictures and videos of one folder that no camera is linked to and whose metadata names none that
 * could be matched, from one source, as their names or folders say (`source`, absent when they do not).
 * `takeout` when the folder lies in a Google Photos export, whatever its files' names say.
 */
export type UnnamedMedia = { folder: string; source?: Exclude<StagingSource, 'generic'>; takeout?: true; paths: string[] };

/**
 * `camera-scan --within <folder>`: the pictures and videos in the tree there that no camera is linked
 * to, read already, asked about by nobody: not those a person answered for (`cameraManual`) or put
 * aside (`cameraDismissed`), nor screenshots. `proposals` are the unregistered cameras they name, the
 * one with the most files first; `unnamed` those that name none; `matched` how many name a registered
 * camera, which `camera-link` or `camera-relink` links.
 */
export type FolderScanResult = {
  within: string;
  registered: number;
  proposals: (CameraProposal & { paths: string[] })[];
  unnamed: UnnamedMedia[];
  matched: number;
};

/** `camera-link --camera`, `--none` or `--clear`: how many files it was said of, and how many are linked to a camera (`cameraPath`, when one was named) after it. */
export type CameraLinkByHandResult = { ok: true; cameraPath?: string; files: number; linked: number };

/** One camera `camera-cover` linked a picture for; `replaced` is the target of the link it replaced. */
export type CameraCoverResult = { path: string; cover: string; replaced?: string };

/** `camera-cover`: how many cameras it looked at, and the ones whose cover it wrote. */
export type CameraCoverSweep = { scanned: number; updated: number; cameras: CameraCoverResult[] };

/** When something was seen on a camera's pictures: on how many, and the first and last day (`YYYY-MM-DD`) of the dated ones. */
export type CameraSighting = { files: number; first?: string; last?: string };

/**
 * `camera-usage`: what the maker notes of the pictures linked to a camera say about it. `files` is
 * how many are linked; each list is empty when none of them carry it.
 */
export type CameraUsage = {
  /** The camera's path. */
  camera: string;
  files: number;
  /** How many pictures it had taken, as the highest count a day's pictures carry, oldest day first. */
  shutter: { date: string; count: number }[];
  /** Each firmware it ran, in the order it was first seen. */
  firmware: ({ version: string } & CameraSighting)[];
  /** Each lens used on it, most used first. */
  lenses: ({ lens: string } & CameraSighting)[];
};
