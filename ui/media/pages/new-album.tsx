import type { AlbumCreateAnswer, HighlightsAnswer, TripAlbumAnswer } from '@archive/media/api';
import { NewAccessFields, RouteForm } from '@ein/ui/components';
import { useSurface } from '@ein/ui/hooks';
import { shq } from '@ein/ui/lib';
import { execCommand, notify } from '@ein/ui/signals';
import { useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import { NewAlbumFields } from '../components/NewAlbumFields.tsx';
import { finishAlbum, useAlbumDraft } from '../hooks/useAlbumDraft.ts';
import { albumRoute } from '../lib/album-path.ts';
import { choiceFromParams, highlightsCommand, PERIOD_PARAM, periodName } from '../lib/highlights.ts';

/** The shell's dialog takes its frame from here; as a page, this is its heading. */
export const handle = { title: 'Create Album', icon: 'photo', pattern: 'album', dialogSize: 'lg', signedIn: true };

/**
 * `/albums/new`, in the dialog from the top bar's Create menu or as a page of its own: an album
 * with everything about it set at once, its access too. With `?track=` (a track's path) and
 * `?trip=` the album is made of that trip of the track (`trip-album --new`), from its card on a
 * device's Trips tab; `?name=` is the name it starts with and `?of=` the trip's days as the card
 * shows them. With `?period=` and the rest of the Highlights page's parameters it is made of those
 * highlights (`highlights --album`).
 */
export default function NewAlbumPage() {
  const surface = useSurface();
  const [params] = useSearchParams();
  const track = params.get('track');
  const trip = params.get('trip');
  const of = params.get('of');
  const highlights = params.has(PERIOD_PARAM) ? choiceFromParams(params) : undefined;
  const draft = useAlbumDraft(useMemo(() => ({ name: params.get('name') ?? '' }), []));
  const { setup } = draft;

  const create = async () => {
    if (!setup) return;
    const about = `--name ${shq(setup.title)}${setup.access ? ' --access private' : ''}`;
    let path: string;
    if (highlights) {
      const made = await execCommand<HighlightsAnswer>(`${highlightsCommand(highlights)} --album ${about}`);
      path = made.album!;
      if (!made.looked) {
        notify({ color: 'yellow', message: 'The media service did not answer, so the album was made without looking at what the pictures show. Look it through.' });
      }
    } else if (track && trip) path = (await execCommand<TripAlbumAnswer>(`trip-album ${shq(track)} ${shq(trip)} --new ${about}`)).album;
    else path = (await execCommand<AlbumCreateAnswer>(`album create ${about}`)).path;
    const { gone } = await finishAlbum(setup, path);
    if (gone) surface.close();
    else surface.openPage(albumRoute(path));
  };

  return (
    <RouteForm submit={create} disabled={!setup} submitLabel='Create album' access={<NewAccessFields access={draft.access} />}>
      <NewAlbumFields
        draft={draft}
        nameHint={highlights ? `An album of the highlights of ${periodName(highlights.period)}` : track && trip && of ? `An album of the trip ${of}` : undefined}
      />
    </RouteForm>
  );
}
