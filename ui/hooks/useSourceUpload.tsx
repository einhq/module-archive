import { type ReactNode, useRef, useState } from 'react';
import { TEMP_PATH } from '@ein/paths';
import { fileUrl, shq, uuidv4 } from '@ein/ui/lib';
import { execCommand, notify } from '@ein/ui/signals';
import type { SourceAddAnswer } from '@archive/sources/api';

/**
 * Put a file in /tmp and answer the path it got. Nothing there is indexed, and `source-add` moves
 * it to the kept documents; one it refuses is swept a day later.
 */
const putInTemp = async (file: File): Promise<string> => {
  const response = await fetch(`${fileUrl(TEMP_PATH)}/?name=${encodeURIComponent(`source-${uuidv4()}`)}`, {
    method: 'POST',
    headers: { 'Content-Type': file.type || 'application/octet-stream' },
    body: file,
  });
  if (!response.ok) throw new Error(`it could not be sent (HTTP ${response.status})`);
  const answer = await response.json() as { path?: unknown };
  if (typeof answer.path !== 'string') throw new Error('it was sent but no path came back');
  return answer.path;
};

/**
 * Files from the reader's device kept as sources of `node` (`source-add`), each under its own
 * name. `open` raises a file picker; `input`, the picker, has to be rendered somewhere on the page,
 * and `sending` is true while files go.
 */
export function useSourceUpload(node: string, onAdded?: () => void): { open: () => void; sending: boolean; input: ReactNode } {
  const [sending, setSending] = useState(false);
  const picker = useRef<HTMLInputElement>(null);

  const upload = async (files: File[]) => {
    if (files.length === 0) return;
    setSending(true);
    let added = 0;
    // Each file on its own: one that fails says so, and the others are still kept.
    for (const file of files) {
      try {
        const path = await putInTemp(file);
        await execCommand<SourceAddAnswer>(`source-add ${shq(node)} ${shq(path)} --name ${shq(file.name)}`);
        added++;
      } catch (error) {
        notify({ message: `${file.name}: ${error instanceof Error ? error.message : String(error)}`, color: 'red' });
      }
    }
    setSending(false);
    if (added > 0) {
      notify({ message: added === 1 ? 'Source added' : `${added} sources added`, color: 'green' });
      onAdded?.();
    }
  };

  const input = (
    <input
      ref={picker}
      type='file'
      multiple
      hidden
      onChange={(event) => {
        const files = [...(event.currentTarget.files ?? [])];
        // Emptied, so the same file chosen again still changes it.
        event.currentTarget.value = '';
        void upload(files);
      }}
    />
  );

  return { open: () => picker.current?.click(), sending, input };
}
