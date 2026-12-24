import type { AlbumCreateAnswer, TripAlbumAnswer } from '@archive/media/api';
import { NewAccessFields, RouteForm } from '@ein/ui/components';
import { useSurface } from '@ein/ui/hooks';
import { shq } from '@ein/ui/lib';
import { execCommand } from '@ein/ui/signals';
import { useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import { NewAlbumFields } from '../components/NewAlbumFields.tsx';
import { finishAlbum, useAlbumDraft } from '../hooks/useAlbumDraft.ts';
import { albumRoute } from '../lib/album-path.ts';

/** The shell's dialog takes its frame from here; as a page, this is its heading. */
export const handle = { title: 'Create Album', icon: 'photo', pattern: 'album', dialogSize: 'lg', signedIn: true };

/**
 * `/albums/new`, in the dialog from the top bar's Create menu or as a page of its own: an album
 * with everything about it set at once, its access too. With `?track=` (a track's path) and
 * `?trip=` the album is made of that trip of the track (`trip-album --new`), from its card on a
 * device's Trips tab; `?name=` is the name it starts with and `?of=` the trip's days as the card
 * shows them.
 */
export default function NewAlbumPage() {
  const surface = useSurface();
  const [params] = useSearchParams();
  const track = params.get('track');
  const trip = params.get('trip');
  const of = params.get('of');
  const draft = useAlbumDraft(useMemo(() => ({ name: params.get('name') ?? '' }), []));
  const { setup } = draft;

  const create = async () => {
    if (!setup) return;
    const about = `--name ${shq(setup.title)}${setup.access ? ' --access private' : ''}`;
    const path = track && trip
      ? (await execCommand<TripAlbumAnswer>(`trip-album ${shq(track)} ${shq(trip)} --new ${about}`)).album
      : (await execCommand<AlbumCreateAnswer>(`album create ${about}`)).path;
    const { gone } = await finishAlbum(setup, path);
    if (gone) surface.close();
    else surface.openPage(albumRoute(path));
  };

  return (
    <RouteForm submit={create} disabled={!setup} submitLabel='Create album' access={<NewAccessFields access={draft.access} />}>
      <NewAlbumFields draft={draft} nameHint={track && trip && of ? `An album of the trip ${of}` : undefined} />
    </RouteForm>
  );
}
