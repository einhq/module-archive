/**
 * A photo that zooms and pans inside its box, outside the lightbox (`useZoomPan`): the wheel zooms
 * about the pointer, a drag pans, a double-click (or double-tap) zooms in on a point and out again,
 * two fingers pinch, and the buttons in the corner step in, out and back to fit. A zoomed picture
 * asks for a larger rendition, as the lightbox's does.
 */

import { TablerIcon } from '@ein/ui/components';
import type { MediaItem } from '@ein/ui/signals';
import { ActionIcon, Box, Group } from '@mantine/core';
import { useRef, useState } from 'react';
import { useZoomPan } from '../hooks/useZoomPan.ts';
import { lightboxPhotoSources } from '../lib/lightbox-image.ts';
import { isZoomed, stepZoom, toggleZoom, ZOOM_IDENTITY, zoomedSizes } from '../lib/lightbox-zoom.ts';

type ZoomableImageProps = {
  media: MediaItem;
  reloadToken: number;
  alt: string;
};

export function ZoomableImage({ media, reloadToken, alt }: ZoomableImageProps) {
  const imageRef = useRef<HTMLImageElement | null>(null);
  const { box, zoom, setZoom, dragging, frame, focal, handlers } = useZoomPan(imageRef);
  const [failed, setFailed] = useState(false);

  const sources = lightboxPhotoSources(media, reloadToken);
  const source = failed && sources.fallback ? sources.fallback : sources.primary;
  const zoomed = isZoomed(zoom);

  return (
    <Box
      ref={box}
      data-zoomable-image
      {...handlers}
      // Double-tap arrives as a dblclick too.
      onDoubleClick={(event) => setZoom(toggleZoom(zoom, focal(event.clientX, event.clientY), frame()))}
      style={{
        position: 'relative',
        overflow: 'hidden',
        width: '100%',
        height: '100%',
        background: 'black',
        touchAction: 'none',
        userSelect: 'none',
        cursor: zoomed ? (dragging ? 'grabbing' : 'grab') : 'zoom-in',
      }}
    >
      <img
        ref={imageRef}
        src={source.src}
        {...(source.srcSet ? { srcSet: source.srcSet, sizes: zoomedSizes(zoom.scale) } : {})}
        alt={alt}
        onError={() => setFailed(true)}
        style={{
          width: '100%',
          height: '100%',
          objectFit: 'contain',
          transform: `translate(${zoom.x}px, ${zoom.y}px) scale(${zoom.scale})`,
          transformOrigin: 'center',
          transition: dragging ? 'none' : 'transform 120ms ease-out',
        }}
      />
      <Group gap={4} style={{ position: 'absolute', right: 8, bottom: 8 }}>
        <ActionIcon variant='filled' color='dark' aria-label='Zoom out' disabled={!zoomed} onClick={() => setZoom(stepZoom(zoom, -1, frame()))}>
          <TablerIcon name='zoom-out' size={16} />
        </ActionIcon>
        <ActionIcon variant='filled' color='dark' aria-label='Zoom in' onClick={() => setZoom(stepZoom(zoom, 1, frame()))}>
          <TablerIcon name='zoom-in' size={16} />
        </ActionIcon>
        <ActionIcon variant='filled' color='dark' aria-label='Fit the picture' disabled={!zoomed} onClick={() => setZoom(ZOOM_IDENTITY)}>
          <TablerIcon name='arrows-minimize' size={16} />
        </ActionIcon>
      </Group>
    </Box>
  );
}
