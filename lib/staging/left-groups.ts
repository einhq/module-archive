/**
 * The suggested groups a filing, a discard or a replacement takes its files from, as they were: what the audit trail cannot
 * give back. The trail keeps a value over 8 KiB as its size alone, a large group's stacks and parts
 * among them, and says nothing of what was changed in a group between the decision and its undo, as a
 * refresh that drops the stacks of the photos that left. So the server writes each group down as the
 * decision finds it (`recordLeft`), for `undoByTrail`, `undoDiscard` and `undoReplace`.
 */
import type { GroupSnapshot } from '@archive/staging/api';
import { type Command, isAdmin } from '@ein/client';
import { type AutoAlbumMeta, COVER_LINK_NAME, isMemberKey, memberKeyOf, toggleMembers } from '@archive/staging/auto-album';
import { idsAt } from '@archive/staging/nodes-at';
import { READER } from '@archive/staging/trail';
import { dropServerRecord, readServerRecord, sweepServerRecords, writeServerRecord } from '@archive/staging/server-records';

type Vfs = Command['sys']['vfs'];
type Access = Command['access'];

const KIND = 'left-groups';

/**
 * A group a decision takes files from: the links that leave it, and the ids of all its members: those that stay in
 * it, and those hidden from the caller, which are no members to them, too.
 */
export type LeftGroup = GroupSnapshot & { members: string[] };

/** The library photo a staged file takes the place of, that file, each by id and where it was, and the share links (ids) that opened the photo. */
export type Replaced = { photo: { id: string; path: string }; file: { id: string; path: string }; links: string[] };

/**
 * What the record of a decision holds: the groups and, of a filing, which of them (its id) becomes the album, the album
 * (its id) when it was made for this filing just before it, and the folder filed into (its id) when that is there already.
 * Of a replacement, the folder and what takes whose place there. Of any, whether an administrator decided it, who may be none by the time it is undone.
 */
type LeftGroups = { groups: LeftGroup[]; becomes?: string; made?: string; into?: string; replaced?: Replaced; byAdministrator?: boolean };

/** Write down for the journal entry whose node is `entry` the `groups` its decision, made with the access `by`, is about to take files from, before it does. */
export const recordLeft = async (vfs: Vfs, by: Access, entry: string, groups: GroupSnapshot[], more: Omit<LeftGroups, 'groups' | 'byAdministrator'>): Promise<void> => {
  const left: LeftGroup[] = [];
  for (const group of groups) {
    const targets = (await vfs.children(READER, group.path, { all: true })).flatMap(({ name, node }) =>
      name !== COVER_LINK_NAME && node.props.softlink !== undefined ? [node.props.softlink] : []
    );
    left.push({ ...group, members: [...new Set((await idsAt(vfs, READER, targets)).values())] });
  }
  await writeServerRecord(vfs, KIND, entry, { groups: left, ...more, ...(isAdmin(by) ? { byAdministrator: true } : {}) } satisfies LeftGroups);
};

/** What `recordLeft` wrote for the entry whose node is `entry`. */
export const leftGroupsOf = (vfs: Vfs, entry: string): Promise<LeftGroups | undefined> => readServerRecord<LeftGroups>(vfs, KIND, entry);

/** Drop what `recordLeft` wrote for entries that are gone. */
export const sweepLeft = (vfs: Vfs): Promise<void> => sweepServerRecords(vfs, KIND);

/** Drop what `recordLeft` wrote for the entry whose node is `entry`, once it is undone. */
export const forgetLeft = (vfs: Vfs, entry: string): Promise<void> => dropServerRecord(vfs, KIND, entry);

/**
 * The attrs of `group` as it was, holding of its members only `ids`. Its key says as much as it did:
 * one that fitted the members fits these, and one that did not, as after a change by hand, still does not.
 */
export const attrsHolding = (group: LeftGroup, ids: string[]): Record<string, unknown> => {
  const meta = group.attrs.autoAlbum as AutoAlbumMeta | undefined;
  if (!meta) return group.attrs;
  const held = new Set(ids);
  const keyed = !isMemberKey(meta.memberKey)
    ? meta.memberKey
    : meta.memberKey === memberKeyOf(group.members)
    ? memberKeyOf(held)
    : toggleMembers(meta.memberKey, group.members.filter((id) => !held.has(id)));
  return { ...group.attrs, autoAlbum: { ...meta, memberKey: keyed, memberCount: held.size } };
};
