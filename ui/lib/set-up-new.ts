import { type NewAccess, type NewAccessOutcome, tellSetUp } from '@ein/ui/hooks';
import { shq } from '@ein/ui/lib';
import { execCommand } from '@ein/ui/signals';
import { labelsChanged } from '../components/NodeLabels.tsx';

/**
 * Set the rest of what a form just made at `path`: run `commands`, give it `labels` and last the
 * access chosen, which may give it to another owner. It is there whatever of this fails, so nothing
 * is thrown: the reader is told (`tellSetUp`). Answers whether it is hidden from this sign-in.
 */
export async function setUpNew(
  title: string,
  path: string,
  { commands, labels, access }: { commands: string[]; labels: string[]; access: NewAccess },
): Promise<{ gone: boolean }> {
  const outcome: NewAccessOutcome = {};
  const failed = (reason: unknown) => {
    outcome.error ??= reason instanceof Error ? reason.message : String(reason);
  };
  for (const command of commands) await execCommand(command).catch(failed);
  if (labels.length > 0) await execCommand(`label add ${shq(path)} ${labels.map(shq).join(' ')}`).then(labelsChanged, failed);
  if (access.changed) await access.apply(path).then((applied) => Object.assign(outcome, applied), failed);
  tellSetUp(title, outcome);
  return { gone: outcome.gone === true };
}
