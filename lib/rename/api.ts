/**
 * What the commands that give a node of the archive another slug answer with under `JSON_OUTPUT=1`, as
 * types: `person-rename`, `album-rename`, `location-rename` and `camera-rename`. Import-free, so pages and other modules
 * import them too.
 */

/** One node a rename moved, or with `--dry-run` would move, to another slug. */
export type NodeRename = {
  id: string;
  name: string;
  from: string;
  to: string;
  /** The softlinks to it, or to something under it, that were re-pointed. */
  links: number;
  /** How many of those bore its old slug as their name, and took the new one. */
  linksRenamed: number;
  /**
   * How many others keep its path, and have the new one: the deleted accounts whose person they are
   * (`/etc/former-users.yaml`), the photos of a camera, the suggested albums at a location and the trips that
   * name a location or an album.
   */
  kept: number;
  /** With `--verbose`: each of the links, where it was, and where it is now when it was renamed. */
  linkList?: { path: string; to?: string }[];
};

/** What each rename command answers: the nodes renamed, and those that could not be. One whose slug is right already is in neither. */
export type RenameAnswer = { ok: boolean; dryRun: boolean; renamed: NodeRename[]; failed: { path: string; error: string }[] };
