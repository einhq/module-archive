/**
 * The staging category a phone's photo backup goes into, called after the phone.
 */

import type { Command } from '@ein/client';
import { type CategoryEntry, editCategory, readCategories } from '@archive/staging/category';
import { initStaging } from '@archive/staging/init';
import { categorySlug, freeSlug, stagingRoots } from '@archive/staging/paths';

/**
 * The category `user`'s phone `label` backs its photos up into: the one called so, whichever case,
 * or a new one, in a staging area made now when there is none. A phone signed in again finds its own.
 */
export const phoneCategory = async (cmd: Command, user: string, label: string): Promise<CategoryEntry> => {
  const categories = await readCategories(cmd.sys.vfs, cmd.access, user);
  const own = categories.find((category) => category.settings.label.toLowerCase() === label.toLowerCase());
  if (own) return own;
  if (!(await cmd.sys.vfs.exists(cmd.access, stagingRoots(user).filesPath))) await initStaging(cmd.sys.vfs, cmd.access, user);
  const names = categories.map((category) => category.name);
  const name = freeSlug(categorySlug(label), names) || freeSlug('phone', names);
  const { entry } = await editCategory(cmd, user, name, { create: true, label });
  return entry!;
};
