import { Box } from '@mantine/core';
import { effect } from '@preact/signals-react';
import { useEffect, useLayoutEffect, useState } from 'react';
import { useLocation, useNavigate, useNavigationType, useParams } from 'react-router-dom';
import { MediaLightbox } from '../components/MediaLightbox.tsx';
import { slideshowFromSearch } from '../lib/slideshow-search.ts';
import { lightboxRestedPath } from '../signals/lightbox.ts';
import { usePageSubject, useSurface } from '@ein/ui/hooks';
import { lightboxRoute } from '@ein/ui/lib';
import { currentMediaItem, endLightbox, isLightboxOpen, showLightboxPath } from '@ein/ui/signals';

export const handle = { fullBleed: true };

/** The location state of a route that moved to the picture the lightbox had stopped on. */
const FOLLOWING = { followsLightbox: true };

/**
 * One media file in the lightbox. Opened from a grid it is shown full screen over the page,
 * walking the list it was opened from (`openMediaAt`); opened by its URL it is the page, and
 * walks what the page behind offers, or nothing, and says it is about the file (`usePageSubject`).
 * Given to a screen (`?slideshow=screen`) it covers the whole window, as the full-screen surface
 * does, with nothing of the shell around it.
 */
export default function MediaPage() {
  const { id } = useParams();
  const path = id ? decodeURIComponent(id) : undefined;
  const navigate = useNavigate();
  const surface = useSurface();
  const { search, state } = useLocation();
  // Read once: the slideshow takes the parameter out of the address as it starts.
  const [screen] = useState(() => slideshowFromSearch(search) === 'screen');
  usePageSubject({ title: path?.split('/').pop(), node: path });

  // The lightbox shows the route's picture, but for a route that followed the lightbox: it can land
  // after a further step, which showing its picture would undo. A reload or Back to such a route
  // (a `POP`) shows its picture as any other does.
  const followed = useNavigationType() === 'REPLACE' && state?.followsLightbox === true;
  useLayoutEffect(() => {
    if (path && !(followed && isLightboxOpen.peek())) showLightboxPath(path);
  }, [path]);

  // The route follows the lightbox: arrowing to the next picture replaces it, so the URL names
  // what is shown and Back still closes the whole visit in one step. It follows once the viewer
  // has stopped on the picture (`lightboxRestedPath`): a replace renders the page behind and the
  // shell again, which a run of swipes would otherwise pay for every picture it passes.
  useEffect(() =>
    effect(() => {
      const item = currentMediaItem.value;
      if (item && item.path !== path && lightboxRestedPath.value === item.path) navigate(lightboxRoute(item.path), { replace: true, state: FOLLOWING });
    }), [navigate, path]);

  // Gone — Back, or the surface closed under it — while a picture was still open: the grid
  // takes it back. A layout cleanup, so the picture is still laid out to shrink into its tile.
  useLayoutEffect(() => () => endLightbox(true), []);

  if (surface.kind !== 'page') return <MediaLightbox />;
  if (screen) {
    return (
      <Box pos='fixed' style={{ inset: 0, zIndex: 'calc(var(--mantine-z-index-modal) - 2)' }}>
        <MediaLightbox />
      </Box>
    );
  }
  return (
    <Box h='calc(100dvh - var(--app-shell-header-height))' pos='relative'>
      <MediaLightbox />
    </Box>
  );
}
