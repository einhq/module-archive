import type { useAlbumDraft } from '../hooks/useAlbumDraft.ts';
import { AlbumFields } from './AlbumFields.tsx';

/** What a new album's form has under Details, over `useAlbumDraft`: what the Edit dialog has. */
export function NewAlbumFields({ draft, nameHint }: { draft: ReturnType<typeof useAlbumDraft>; nameHint?: string }) {
  return (
    <AlbumFields
      name={draft.name}
      onName={draft.setName}
      nameHint={nameHint}
      labels={draft.labels}
      details={draft.details}
      onDetails={draft.setDetails}
      media={draft.media}
    />
  );
}
