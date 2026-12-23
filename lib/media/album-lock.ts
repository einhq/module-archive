/**
 * The album lock: whoever changes an album's stack manifest (`attrs.mediaStacks`) reads it and
 * writes it holding the lock of that album's node id, so a refresh, a person's change of a stack
 * and a staging edit that brings stacks along never write over each other.
 *
 * The lock lives in this process. A lib file is loaded once per process and shared by every
 * command that imports it. Whoever also holds a category's lock (`@archive/staging/lock`) takes
 * that one first.
 */

/** The tail of each album's queue: settles once everything queued on it so far has run. */
const tails = new Map<string, Promise<void>>();

/** Run `fn` once every earlier holder of `albumId`'s lock is done, holding it until `fn` settles. Not reentrant. */
export const withAlbumLock = async <T>(albumId: string, fn: () => Promise<T>): Promise<T> => {
  const before = tails.get(albumId) ?? Promise.resolve();
  let release!: () => void;
  const held = new Promise<void>((resolve) => release = resolve);
  const tail = before.then(() => held);
  tails.set(albumId, tail);
  await before;
  try {
    return await fn();
  } finally {
    release();
    if (tails.get(albumId) === tail) tails.delete(albumId);
  }
};
