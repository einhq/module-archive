/**
 * The process-wide lock around deciding whose a face or voice is: find → decide → create → write.
 *
 * Two faces, or two voices, of the same new person decided at once would each see "no match" and
 * start a person. Naming, merging and taking people away hold it too, since a face given to somebody
 * who is meanwhile merged or taken away would be left with a person who is gone. `#!ts` bins are
 * imported into the one Deno process and an aliased lib resolves to a single module, so this really
 * is process-wide.
 *
 * It is not reentrant: what runs under it must not take it again.
 */
let queue: Promise<unknown> = Promise.resolve();

/** Run `fn` once everything that asked for the lock before it is done. */
export const withAssignLock = <T>(fn: () => Promise<T>): Promise<T> => {
  const run = queue.then(fn, fn);
  // Keep the chain alive regardless of this call's outcome.
  queue = run.then(() => {}, () => {});
  return run;
};
