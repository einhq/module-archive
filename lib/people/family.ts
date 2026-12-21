/**
 * The family closest to one person, in the order a page of people opens on: the person, whoever
 * they live with, their children, parents and siblings, then grandchildren and grandparents. Two
 * generations each way and no further, so it is a handful of reads however large the tree is.
 */

import { CHILDREN_DIR, type Ctx, getGender, type Kinship, PARENTS_DIR, PARTNERS_DIR, readRelationDir, type RelationEntry } from '@archive/people/genealogy';

/** One relative, and what they are to the person asked about. */
type Relative = { path: string; kin: Kinship };

/** A partnership that ended while both lived. One that ended with a partner's death did not. */
const parted = (partner: RelationEntry, died: string | undefined): boolean => partner.to !== undefined && partner.to.slice(0, 4) !== died?.slice(0, 4);

/**
 * The close family of `person`, themselves first, each once by their nearest tie. `lifeOf` gives a
 * person's dates: relatives of one kind come in the order they were born, those without a date last.
 */
export const closeFamily = async (ctx: Ctx, person: string, lifeOf: (path: string) => { born?: string; died?: string } | undefined): Promise<Relative[]> => {
  const read = async (path: string, dir: string) => (await readRelationDir(ctx.vfs, ctx.access, path, dir)).filter((entry) => entry.target);
  const oldestFirst = (a: Relative, b: Relative) => (lifeOf(a.path)?.born ?? '9999').localeCompare(lifeOf(b.path)?.born ?? '9999') || a.path.localeCompare(b.path);
  /** The kind of a parent link, when it is not by blood. */
  const nonBlood = (entry: RelationEntry) => entry.kind === 'step' || entry.kind === 'adoptive' || entry.kind === 'foster' ? { nonBlood: entry.kind } as const : {};

  const [partners, children, parents] = await Promise.all([read(person, PARTNERS_DIR), read(person, CHILDREN_DIR), read(person, PARENTS_DIR)]);
  const [childrensChildren, parentsParents, parentsChildren] = await Promise.all([
    Promise.all(children.map((child) => read(child.target, CHILDREN_DIR))),
    Promise.all(parents.map((parent) => read(parent.target, PARENTS_DIR))),
    Promise.all(parents.map((parent) => read(parent.target, CHILDREN_DIR))),
  ]);

  /** How many of the person's parents each sibling shares. */
  const shared = new Map<string, number>();
  for (const sibling of parentsChildren.flat()) shared.set(sibling.target, (shared.get(sibling.target) ?? 0) + 1);

  const line = async (kind: 'ancestor' | 'descendant', near: RelationEntry[], far: RelationEntry[][]): Promise<Relative[]> =>
    await Promise.all(
      near.flatMap((through, i) =>
        far[i].map(async ({ target }): Promise<Relative> => ({ path: target, kin: { kind, genders: [await getGender(ctx, through.target), await getGender(ctx, target)] } }))
      ),
    );
  const next = async (kind: 'ancestor' | 'descendant', entries: RelationEntry[]): Promise<Relative[]> =>
    await Promise.all(
      entries.map(async (entry): Promise<Relative> => ({ path: entry.target, kin: { kind, genders: [await getGender(ctx, entry.target)], ...nonBlood(entry) } })),
    );

  const groups: Relative[][] = [
    [{ path: person, kin: { kind: 'self' } }],
    partners.filter((partner) => !parted(partner, lifeOf(partner.target)?.died)).map(({ target }) => ({ path: target, kin: { kind: 'partner' } })),
    await next('descendant', children),
    await next('ancestor', parents),
    await Promise.all([...shared].map(async ([path, count]): Promise<Relative> => ({ path, kin: { kind: 'sibling', gender: await getGender(ctx, path), half: count < 2 } }))),
    await line('descendant', children, childrensChildren),
    await line('ancestor', parents, parentsParents),
  ];

  const seen = new Set<string>();
  return groups.flatMap((group) => group.sort(oldestFirst)).filter(({ path }) => !seen.has(path) && seen.add(path));
};
