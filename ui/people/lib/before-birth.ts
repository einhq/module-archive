import { shq } from '@ein/ui/lib';
import { notify } from '@ein/ui/signals';
import { DETACH_CHUNK } from './person-detach.ts';

/**
 * What `person-merge` and `person-detach --to` say of the faces they left where they were: their
 * photos were taken before the person was born (ein/core#1587).
 */
export type BeforeBirth = { beforeBirth?: string[]; born?: string | null };

/** What `person-merge` answers for each person folded into another. */
export type MergedPerson = {
  src: string;
  dst: string;
  dstName: string;
  faces: number;
  voices: number;
  /** How many faces the caller cannot see stayed for the same reason, when no other did. */
  beforeBirthUnseen?: number;
} & BeforeBirth;

/** Whether faces stayed on the person merged away, who is then still there. */
export const keptSource = (merged: MergedPerson): boolean => !!merged.beforeBirth?.length || !!merged.beforeBirthUnseen;

/** Whether the merge added anything to the destination: false when every face stayed and no voice went. */
export function mergeMoved(merged: MergedPerson): boolean {
  return !keptSource(merged) || merged.faces + merged.voices > 0;
}

/** `execCommand`, taken as a parameter as `person-detach.ts` does. */
type Exec = <T>(command: string) => Promise<T>;

/**
 * Say that faces stayed off a person because their photos are older than the person, and offer to
 * move them all the same: a birth date or a photo's date can be the wrong one. Nothing when every
 * face moved. `onMoved` runs once they have, so the page can show it.
 */
export function noticeBeforeBirth(exec: Exec, stayed: BeforeBirth, person: { path: string; name?: string }, onMoved?: () => void): void {
  const paths = stayed.beforeBirth ?? [];
  if (paths.length === 0) return;
  const what = paths.length === 1 ? '1 face stayed: its photo was' : `${paths.length} faces stayed: their photos were`;
  noticeStayed(what, stayed, person.name, async () => {
    for (let i = 0; i < paths.length; i += DETACH_CHUNK) {
      await exec(`person-detach --before-birth --to ${shq(person.path)} ${paths.slice(i, i + DETACH_CHUNK).map(shq).join(' ')}`);
    }
  }, onMoved);
}

/** The same for a merge, which may also have left faces the user cannot see: those move by merging again. */
export function noticeMerged(exec: Exec, merged: MergedPerson, onMoved?: () => void): void {
  noticeBeforeBirth(exec, merged, { path: merged.dst, name: merged.dstName }, onMoved);
  const unseen = merged.beforeBirthUnseen ?? 0;
  if (unseen === 0) return;
  const what = unseen === 1 ? '1 face you cannot see stayed: its photo was' : `${unseen} faces you cannot see stayed: their photos were`;
  noticeStayed(what, merged, merged.dstName, () => exec(`person-merge --before-birth ${shq(merged.src)} ${shq(merged.dst)}`), onMoved);
}

function noticeStayed(what: string, { born }: BeforeBirth, name: string | undefined, move: () => Promise<unknown>, onMoved?: () => void): void {
  const moveAnyway = async () => {
    try {
      await move();
      onMoved?.();
    } catch (err) {
      notify({ message: err instanceof Error ? err.message : String(err), color: 'red' });
    }
  };
  notify({
    message: `${what} taken before ${name || 'this person'} was born${born ? ` (${born.split('T')[0]})` : ''}`,
    color: 'yellow',
    action: { label: 'Move anyway', onClick: () => void moveAnyway() },
  });
}
