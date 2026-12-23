import { shq } from '@ein/ui/lib';
import { execCommand } from '@ein/ui/signals';
import type { FileRestoreQueueAnswer } from '@media/api';

/** Files per `file-restore --queue`, so a long selection stays within a command line. */
const QUEUE_CHUNK = 100;

/** The files at `paths` queued to restore by `flags`' steps: how many were, and why the others were refused. */
export const queueRestorations = async (paths: string[], flags: string): Promise<{ queued: number; refused: string[] }> => {
  let queued = 0;
  const refused: string[] = [];
  for (let i = 0; i < paths.length; i += QUEUE_CHUNK) {
    const chunk = paths.slice(i, i + QUEUE_CHUNK);
    const answer = await execCommand<FileRestoreQueueAnswer>(`file-restore --queue ${flags} ${chunk.map(shq).join(' ')}`);
    queued += answer.queued.length;
    refused.push(...answer.refused.map((entry) => entry.reason));
  }
  return { queued, refused };
};
