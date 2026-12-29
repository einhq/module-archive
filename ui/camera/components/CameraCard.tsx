import { EntityCard, picturesIn } from '@ein/ui/components';
import { plainMarkdown } from '@ein/ui/lib';
import type { CameraListEntry } from '@archive/camera/api';
import { cameraYears } from '../lib/camera-shelves.ts';

export const cameraRoute = (camera: Pick<CameraListEntry, 'id'>): string => `/cameras/${encodeURIComponent(camera.id)}`;

/** A camera's card: its picture, which the pointer flips through what it took from, its name, the years it was used in and how many pictures it took. */
export function CameraCard({ camera }: { camera: CameraListEntry }) {
  return (
    <EntityCard
      title={camera.name}
      href={cameraRoute(camera)}
      kind='camera'
      cover={camera.cover}
      flip={camera.files === 0 ? undefined : () => picturesIn('--subject', camera.path)}
      description={cameraYears(camera)}
      count={camera.files}
      hoverText={camera.description && `${camera.name}\n\n${plainMarkdown(camera.description)}`}
    />
  );
}
