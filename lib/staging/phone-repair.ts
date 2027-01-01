/**
 * The categories phones already send to, set up as a phone let in now is (`phoneCategory`): archive up to
 * 0.22.29 neither took away what a phone sent again nor wrote down what it had sent. Every
 * photo the audit trail says arrived in the category is written down (`noteHistory`).
 */
import type { AppPassword } from '@ein/api';
import { type Command, shq } from '@ein/client';
import { type CategoryEntry, editCategory, readCategories } from '@archive/staging/category';
import { noteHistory } from '@archive/staging/resent';

/** The categories of `user`'s that the apps let in as them send photos to. */
const phoneCategories = async (cmd: Command, user: string): Promise<CategoryEntry[]> => {
  const run = await cmd.execute(`JSON_OUTPUT=1 app-password --user ${shq(user)}`);
  if (run.code !== 0) throw new Error(run.stderr.trim() || `the app passwords of ${user} could not be read`);
  const paths = new Set((JSON.parse(run.stdout) as AppPassword[]).flatMap((each) => each.uploads?.path ?? []));
  return paths.size === 0 ? [] : (await readCategories(cmd.sys.vfs, cmd.access, user)).filter((category) => paths.has(category.path));
};

/** What repairing the phones' categories of one user did, or without `apply` would do. */
type Repaired = { changed: number; photos: number; complete: boolean };

/** Set up each category a phone of `user`'s sends to that has no say yet about what is sent again. It can be stopped, and run again. */
export const repairPhoneCategories = async (cmd: Command, user: string, { apply, signal }: { apply: boolean; signal: AbortSignal }): Promise<Repaired> => {
  const result: Repaired = { changed: 0, photos: 0, complete: false };
  for (const category of await phoneCategories(cmd, user)) {
    if (category.settings.resent !== undefined) continue;
    try {
      result.photos += await noteHistory(cmd.sys.vfs, user, category.path, { dryRun: !apply, signal });
    } catch (error) {
      if (signal.aborted) return result;
      throw error;
    }
    // Last, as it says that the category is done.
    if (apply) await editCategory(cmd, user, category.name, { resent: 'remove' });
    result.changed++;
  }
  result.complete = true;
  return result;
};
