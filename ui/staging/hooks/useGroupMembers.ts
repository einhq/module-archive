import { useCallback, useEffect, useRef, useState } from 'react';
import type { StackMember } from '../lib/group-stacks.ts';
import { loadGroupMembers } from '../lib/load-group.ts';
import type { GroupRef } from '../lib/selection-command.ts';

type Members = readonly StackMember[];

/** A group as it is now: one whose members changed is read again. */
const keyOf = (group: GroupRef): string => `${group.path} ${group.staging.memberKey}`;

/**
 * Every member of each of `groups`, a stack's folded photos included, read as a group joins them
 * and forgotten as it leaves. `membersOf` answers what has been read; `read` waits for it, and
 * throws when a group cannot be read.
 */
export function useGroupMembers(groups: readonly GroupRef[]) {
  const [members, setMembers] = useState<ReadonlyMap<string, Members>>(() => new Map());
  const reads = useRef(new Map<string, Promise<Members>>());

  const read = useCallback((group: GroupRef): Promise<Members> => {
    const key = keyOf(group);
    const under = reads.current.get(key);
    if (under) return under;
    const started: Promise<Members> = loadGroupMembers(group.path);
    reads.current.set(key, started);
    started.then(
      (found) => reads.current.get(key) === started && setMembers((previous) => new Map(previous).set(key, found)),
      // A read that failed is tried again by the next to ask.
      () => reads.current.get(key) === started && reads.current.delete(key),
    );
    return started;
  }, []);

  useEffect(() => {
    const wanted = new Set(groups.map(keyOf));
    for (const key of reads.current.keys()) if (!wanted.has(key)) reads.current.delete(key);
    setMembers((previous) => [...previous.keys()].every((key) => wanted.has(key)) ? previous : new Map([...previous].filter(([key]) => wanted.has(key))));
    for (const group of groups) void read(group).catch(() => {});
  }, [groups, read]);

  const membersOf = useCallback((group: GroupRef): Members | undefined => members.get(keyOf(group)), [members]);
  return { membersOf, read };
}
