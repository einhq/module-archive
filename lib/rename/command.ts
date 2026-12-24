/**
 * What `person-rename`, `album-rename`, `location-rename` and `camera-rename` do, each for its own kind.
 * Each node is a rename of its own, so one that stops leaves every node whole, at the old slug or at
 * the new one.
 */
import type { CmdReturn, Command } from '@ein/client';
import { collectUnknownFlags, parseArgs, reportUnknownFlags } from '@ein/client';
import { basename, resolve } from '@std/path';
import type { RenameAnswer } from '@archive/rename/api';
import { type NamedKind, renameNode, rootOf, slugFor, unstyled } from '@archive/rename';

/** What several of a kind are called. */
const PLURALS: Record<NamedKind, string> = { person: 'people', album: 'albums', location: 'locations', camera: 'cameras' };

const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error);

const count = (n: number, what: string): string => `${n} ${what}${n === 1 ? '' : 's'}`;

/** `<kind>-rename`: the nodes named, or with `--all` each whose slug is not in the style of its kind, at another slug. */
export const renameCommand = async (cmd: Command, kind: NamedKind): CmdReturn => {
  const name = `${kind}-rename`;
  const unknown: string[] = [];
  const flags = parseArgs(cmd.args, {
    string: ['slug'],
    boolean: ['all', 'dry-run', 'verbose'],
    alias: { s: 'slug', n: 'dry-run', v: 'verbose' },
    unknown: collectUnknownFlags(unknown),
  });

  if (await reportUnknownFlags(cmd, unknown)) return 1;

  const targets = flags._ as string[];
  if (flags.all ? targets.length > 0 || flags.slug !== undefined : targets.length === 0 || (flags.slug !== undefined && targets.length > 1)) {
    await cmd.writeError(`${name}: usage: ${name} <${kind}>... | ${name} <${kind}> --slug <slug> | ${name} --all\n`);
    return 1;
  }

  const { vfs } = cmd.sys;
  const dryRun = !!flags['dry-run'];
  const answer: RenameAnswer = { ok: true, dryRun, renamed: [], failed: [] };
  let stopped = false;
  cmd.onInterrupt(() => {
    stopped = true;
  });

  const rename = async (path: string, slugOf: () => Promise<string>) => {
    try {
      const slug = await slugOf();
      if (slug === basename(path)) {
        if (!cmd.json) await cmd.writeLn(`${path}: has its slug already`);
        return;
      }
      const renamed = await renameNode(vfs, cmd.access, kind, path, slug, { dryRun, listLinks: !!flags.verbose });
      answer.renamed.push(renamed);
      if (cmd.json) return;
      await cmd.writeLn(
        `${renamed.from} -> ${renamed.to}: ${count(renamed.links, 'link')}, ${renamed.linksRenamed} renamed` +
          (renamed.kept > 0 ? `, ${count(renamed.kept, 'other reference')}` : '') + (dryRun ? ' (dry run)' : ''),
      );
      for (const link of renamed.linkList ?? []) await cmd.writeLn(`  ${link.path}${link.to ? ` -> ${link.to}` : ''}`);
    } catch (error) {
      answer.failed.push({ path, error: messageOf(error) });
      await cmd.writeError(`${name}: ${path}: ${messageOf(error)}\n`);
    }
  };

  const wanted = flags.all
    ? (await unstyled(vfs, cmd.access, kind)).map(({ path, slug }) => ({ path, slugOf: () => Promise.resolve(slug) }))
    : targets.map((arg) => arg.includes('/') ? resolve(cmd.cwd, arg) : `${rootOf(kind)}/${arg}`)
      .map((path) => ({ path, slugOf: () => slugFor(vfs, cmd.access, kind, path, flags.slug) }));
  for (const { path, slugOf } of wanted) {
    if (stopped) break;
    await rename(path, slugOf);
  }

  answer.ok = answer.failed.length === 0 && !stopped;
  if (cmd.json) await cmd.writeJSON(answer satisfies RenameAnswer);
  else if (flags.all) await cmd.writeLn(`${answer.renamed.length} of ${wanted.length} ${PLURALS[kind]} ${dryRun ? 'would be renamed' : 'renamed'}`);
  return answer.ok ? 0 : 1;
};
