import type { CameraLinkByHandResult, CameraProposal, RelinkResult } from '@archive/camera/api';
import { shq } from '@ein/ui/lib';
import { execCommand } from '@ein/ui/signals';

/** What a person says took some files: a registered camera, by path, none of them, or whatever each file's metadata says. */
export type CameraSaid = { camera: string } | 'none' | 'clear';

/** How many files one shell call links. */
const LINK_CHUNK = 50;

/** `camera-link` with what was `said` of `paths`, a chunk at a time; `onProgress` is told how many are done. */
export const sayCamera = async (paths: string[], said: CameraSaid, onProgress?: (done: number) => void): Promise<{ linked: number }> => {
  const flag = typeof said === 'object' ? `--camera ${shq(said.camera)}` : `--${said}`;
  let linked = 0;
  for (let i = 0; i < paths.length; i += LINK_CHUNK) {
    const chunk = paths.slice(i, i + LINK_CHUNK);
    linked += (await execCommand<CameraLinkByHandResult>(`camera-link ${flag} ${chunk.map(shq).join(' ')}`)).linked;
    onProgress?.(i + chunk.length);
  }
  return { linked };
};

/** The route that registers the camera a scan proposed, its fields filled in; `stay` closes the dialog on the page it was opened over, rather than opening the camera's. */
export const registerRoute = (proposal: CameraProposal, stay = false): string => {
  const known = { name: proposal.suggestedName, make: proposal.make, model: proposal.model, serial: proposal.serialNumber, stay: stay ? '1' : undefined };
  return `/cameras/new?${new URLSearchParams(Object.entries(known).flatMap(([key, value]) => (value ? [[key, value]] : [])))}`;
};

/**
 * Give the registered camera a proposal is of the fingerprint it was missing, which links the files
 * already in the archive that carry it; how many it linked.
 */
export const adoptProposal = async (proposal: CameraProposal): Promise<number> => {
  if (!proposal.existingPath) return 0;
  const parts: string[] = [];
  if (proposal.make) parts.push(`--make ${shq(proposal.make)}`);
  if (proposal.model) parts.push(`--model ${shq(proposal.model)}`);
  if (proposal.serialNumber) parts.push(`--serial ${shq(proposal.serialNumber)}`);
  if (parts.length === 0) return 0;
  const result = await execCommand<{ relink?: RelinkResult }>(`camera-update ${shq(proposal.existingPath)} ${parts.join(' ')}`);
  return result.relink?.linked ?? 0;
};
