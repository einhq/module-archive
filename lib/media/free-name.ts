/**
 * The name a file gets in a folder where its own is taken: `name (2).ext`, `name (3).ext`, …, as
 * `trash restore` names one. Imports nothing.
 */

/** `name`, or the first numbered form of it that is not in `used`, which it joins. */
export const takeName = (name: string, used: Set<string>): string => {
  const dot = name.lastIndexOf('.');
  const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
  let free = name;
  for (let n = 2; used.has(free); n++) free = `${stem} (${n})${ext}`;
  used.add(free);
  return free;
};
