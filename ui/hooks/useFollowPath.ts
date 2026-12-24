import { useCallback } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { openRoute } from '@ein/ui/signals';

/**
 * Go on showing a node of `type` whose new name gave it another path: its page is opened at that
 * path's address, with the tab and the filters shown now, in place of the old address, where nothing
 * is any more.
 */
export function useFollowPath(type: 'person' | 'album' | 'location' | 'camera'): (path: string) => void {
  const navigate = useNavigate();
  const { search } = useLocation();
  return useCallback((path) => {
    const route = openRoute(type, path);
    if (route) navigate({ pathname: route, search }, { replace: true });
  }, [navigate, search, type]);
}
