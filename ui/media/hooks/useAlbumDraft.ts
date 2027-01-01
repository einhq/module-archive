import { ALBUMS_ROOT } from '@archive/paths';
import { type NewAccess, type NewAccessOutcome, tellSetUp, useNewAccess } from '@ein/ui/hooks';
import { shq } from '@ein/ui/lib';
import { execCommand } from '@ein/ui/signals';
import { useEffect, useState } from 'react';
import { labelsChanged, labelWords } from '../../components/NodeLabels.tsx';
import { type AlbumDetails, detailCommands, labelCommands, type MediaDays, NO_DETAILS } from '../lib/album-details.ts';

/** What a new album starts with, before anything is typed. */
export type AlbumStart = {
  name: string;
  /** What it will have by itself once it is made: a suggested album's own, which it keeps. */
  description?: string;
  labels?: string[];
  /** Its media's days, which its span starts as. */
  media?: MediaDays;
};

/** An album as the Create album dialog was confirmed: how to make it, and what to set once it is there. */
export type AlbumSetup = {
  title: string;
  /**
   * How `--access` makes it: its creator's alone, for good (`private`) or until `finish` shares it
   * (`unshared`); none, as the creator's new albums are.
   */
  access?: 'private' | 'unshared';
  /**
   * Set the rest on the album at `path`; none when its name is all there is. Never throws: the
   * album is there whatever of it fails. Its access comes last, since that may give the album to
   * another owner. What is in the album gets that access too, or with `within` only the files at
   * those paths do.
   */
  finish?: (path: string, within?: readonly string[]) => Promise<NewAccessOutcome>;
};

const NO_DAYS: MediaDays = { first: null, last: null };

type AlbumDraft = {
  name: string;
  setName: (name: string) => void;
  details: AlbumDetails;
  setDetails: (change: Partial<AlbumDetails>) => void;
  labels: { value: string[]; onChange: (labels: string[]) => void };
  media: MediaDays;
  access: NewAccess;
  /** The album as it stands, to make; undefined while it has no name, or its access is still being read and something else is set. */
  setup: AlbumSetup | undefined;
};

/** A new album being filled in, started afresh from `start` each time it changes; null while its dialog is closed. */
export function useAlbumDraft(start: AlbumStart | null): AlbumDraft {
  const [name, setName] = useState(start?.name ?? '');
  const [kept, setKept] = useState<AlbumDetails>(NO_DETAILS);
  const [details, setDetails] = useState<AlbumDetails>(NO_DETAILS);
  const [labels, setLabels] = useState<string[]>([]);
  const access = useNewAccess('album', ALBUMS_ROOT, { enabled: start !== null });
  const media = start?.media ?? NO_DAYS;

  useEffect(() => {
    if (!start) return;
    const from: AlbumDetails = { ...NO_DETAILS, description: start.description ?? '', start: media.first, end: media.last };
    setName(start.name);
    setKept(from);
    setDetails(from);
    setLabels(start.labels ?? []);
  }, [start]);

  const commandsFor = (path: string) => [...detailCommands(path, kept, details, media), ...labelCommands(path, start?.labels ?? [], labels)];
  const more = commandsFor('').length > 0;

  const title = name.trim();
  const setup: AlbumSetup | undefined = !title || (more && access.loading) ? undefined : !more && !access.changed ? { title } : {
    title,
    ...(access.info ? { access: access.ownerOnly ? 'private' as const : 'unshared' as const } : {}),
    finish: async (path, within) => {
      let error: string | undefined;
      const failed = (reason: unknown) => {
        error ??= reason instanceof Error ? reason.message : String(reason);
      };
      for (const command of commandsFor(path)) await execCommand(command).catch(failed);
      if (labels.length > 0) labelsChanged();
      const applied = await (within ? access.applyWithin(path, within) : access.apply(path)).catch((reason) => {
        failed(reason);
        return { gone: false };
      });
      return { ...applied, ...(error === undefined ? {} : { error }) };
    },
  };

  return {
    name,
    setName,
    details,
    setDetails: (change) => setDetails((previous) => ({ ...previous, ...change })),
    labels: { value: labels, onChange: (next) => setLabels([...new Set(next.flatMap(labelWords))]) },
    media,
    access,
    setup,
  };
}

/** Set the rest of an album just made at `path`, its access on all in it or on the files `within` alone, and tell the reader how it went (`tellSetUp`). Answers whether it is hidden from this sign-in. */
export async function finishAlbum(setup: AlbumSetup, path: string, within?: readonly string[]): Promise<{ gone: boolean }> {
  if (!setup.finish) return { gone: false };
  const outcome = await setup.finish(path, within);
  tellSetUp(setup.title, outcome);
  return { gone: outcome.gone === true };
}

/** `finishAlbum` on the album a decision made at `path`, if it made one; answers whether that leaves the decision to undo, which finds no pictures hidden from the reader. */
export const finishMade = async (setup: AlbumSetup, path: string | undefined): Promise<boolean> => path === undefined || !(await finishAlbum(setup, path)).gone;

/** The flags that make the album of `setup` with `album add` or `album move`, its creator's alone until `finish` has set its access. */
export const createFlags = (setup: AlbumSetup): string => `--create --name ${shq(setup.title)}${setup.access ? ' --access private' : ''}`;
