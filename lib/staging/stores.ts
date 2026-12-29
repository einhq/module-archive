/**
 * Which storage a path is on. A file that goes from one to another is copied, and is then another file to
 * all that leads to it.
 */
import type { Command } from '@ein/client';

/** What tells the storage of a path the reader sees: the point of the deepest mount it lies in. */
export const storeFinder = (vfs: Command['sys']['vfs'], access: Command['access']): (path: string) => string => {
  const points = vfs.mounts(access).map((mount) => mount.point.absPath).sort((a, b) => b.length - a.length);
  return (path) => points.find((point) => path === point || path.startsWith(`${point}/`)) ?? '/';
};
