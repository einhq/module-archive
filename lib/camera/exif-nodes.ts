/** The exif nodes of many files at once, for commands that project a few of their attrs with an aggregate. */
import type { Command } from '@ein/client';

/** Ids given to one batched read. */
export const IDS_PER_CALL = 2_000;

export const chunked = <T>(items: readonly T[], size: number): T[][] => {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) chunks.push(items.slice(i, i + size));
  return chunks;
};

/** The exif node `<file>/metadata/exif` of each of `files` that has one: the file's id by the exif node's, from two hops of child links. */
export const exifNodes = async (cmd: Command, files: string[]): Promise<Map<string, string>> => {
  const metadataOf = new Map<string, string>();
  for (const chunk of chunked(files, IDS_PER_CALL)) {
    for (const [file, children] of await cmd.sys.vfs.getChildLinksByIds(cmd.access, chunk)) {
      const metadata = children.find((child) => child.name === 'metadata');
      if (metadata) metadataOf.set(metadata.id, file);
    }
  }
  const fileOf = new Map<string, string>();
  for (const chunk of chunked([...metadataOf.keys()], IDS_PER_CALL)) {
    for (const [metadata, children] of await cmd.sys.vfs.getChildLinksByIds(cmd.access, chunk)) {
      const exif = children.find((child) => child.name === 'exif');
      if (exif) fileOf.set(exif.id, metadataOf.get(metadata)!);
    }
  }
  return fileOf;
};
