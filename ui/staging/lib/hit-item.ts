import type { SearchResponse } from '@ein/api';
import { mediaItemFrom } from '@ein/ui/lib';
import type { MediaItem } from '@ein/ui/signals';

/** A search hit as a picture of a grid. */
export const itemOf = (hit: SearchResponse['results'][number]): MediaItem =>
  mediaItemFrom({
    path: hit.path,
    ...(hit.memberPath ? { memberPath: hit.memberPath } : {}),
    name: hit.name,
    ...(hit.mimetype ? { mimetype: hit.mimetype } : {}),
    ...(hit.takenAt ? { takenAt: hit.takenAt } : {}),
    ...(hit.width ? { width: hit.width } : {}),
    ...(hit.height ? { height: hit.height } : {}),
    ...(hit.angle ? { angle: hit.angle } : {}),
    ...(hit.duration ? { duration: hit.duration } : {}),
    ...(hit.animated ? { animated: true } : {}),
    ...(hit.stackCount ? { stackCount: hit.stackCount } : {}),
    ownership: hit.ownership,
  });
