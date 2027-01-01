/** Who an administrator is by uid alone, as the audit trail names who made a write. */
import { accessOfUser, ADMIN_ACCESS, type Command, isAdmin } from '@ein/client';
import { GROUPS_PATH, USERS_PATH } from '@ein/paths';

/** The group whose members may make themselves administrators for a while: what they decide then has their own uid. */
const SUDO_PATH = `${GROUPS_PATH}/sudo`;

/** Whether the account `uid` is an administrator's: the administrator itself, or one of a member of `sudo`, disabled or not. One that is gone is nobody's. */
export const isAdministrator = async (vfs: Command['sys']['vfs'], uid: number): Promise<boolean> => {
  if (isAdmin({ uid, gid: uid, gids: [] })) return true;
  const account = (await vfs.children<{ uid?: number }>(ADMIN_ACCESS, USERS_PATH)).find(({ node }) => node.type === 'user' && node.attrs.uid === uid);
  const sudo = await vfs.get<{ gid?: number }>(ADMIN_ACCESS, SUDO_PATH).catch(() => undefined);
  if (!account || sudo?.attrs.gid === undefined) return false;
  return (await accessOfUser(vfs, ADMIN_ACCESS, account.name)).gids.includes(sudo.attrs.gid);
};
