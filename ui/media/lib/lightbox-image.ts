import type { MediaItem } from '@ein/ui/signals';
import { bust, bustSrcSet, displayDims, displayUrl, fileUrl, imageSrcSet } from '@ein/ui/lib';
import type { MediaVersion } from '@archive/media/api';

type LightboxPhoto = Pick<MediaItem, 'path' | 'fullUrl' | 'srcSet'> & Partial<Pick<MediaItem, 'mimetype' | 'angle'>>;

/** The formats of an animation, which a rendition of it, a still, does not show moving. */
const MOVING = new Set(['image/gif', 'image/apng']);

type LightboxPhotoSource = {
  src: string;
  srcSet?: string;
};

/**
 * The photo sources a lightbox should try, in order.
 *
 * A search result cannot prove which rendition files exist, so it optimistically carries
 * the display ladder. If any candidate in that ladder 404s, the browser does not retry the
 * `<img>`'s `src`; the caller must remove the whole `srcset` and explicitly load the original.
 *
 * A picture in an animation's format is shown from its original, so it plays. One turned
 * by hand is not: only its renditions are turned.
 */
export function lightboxPhotoSources(
  media: LightboxPhoto,
  version: number,
): { primary: LightboxPhotoSource; fallback?: LightboxPhotoSource } {
  if (MOVING.has(media.mimetype ?? '') && !media.angle) return { primary: { src: bust(fileUrl(media.path), version) } };
  const srcSet = bustSrcSet(media.srcSet, version);
  const primary: LightboxPhotoSource = {
    src: bust(media.fullUrl, version),
    ...(srcSet ? { srcSet } : {}),
  };
  const fallback = { src: bust(fileUrl(media.path), version) };

  // An item whose source already is the original has nowhere else to go. A srcset still
  // needs a fallback even in that case, because dropping it is what makes `src` effective.
  return primary.src !== fallback.src || primary.srcSet ? { primary, fallback } : { primary };
}

/**
 * `item` standing at `angle`. A quarter turn swaps the picture's axes, and the display rendition
 * and the `srcset` widths are chosen from that shape, so they are rebuilt with it.
 */
export function itemAtAngle(item: MediaItem, angle: number): MediaItem {
  const turned = { ...item, angle };
  const dims = displayDims(turned);
  return {
    ...turned,
    fullUrl: displayUrl(item.path, item.type, item.hasDerivatives, dims),
    srcSet: imageSrcSet(item.path, item.type, item.hasDerivatives, dims),
  };
}

/**
 * `item` drawn from the restored copy shown in its place, when that is larger than the picture. The
 * picture's own renditions answer with the copy's of the same box, and a small picture has no box as
 * large as an enlarged copy, so the copy's larger ones are asked for by the copy's own path.
 */
export function itemShownLarger(item: MediaItem, versions: MediaVersion[]): MediaItem {
  const copy = versions.find((version) => version.shown);
  if (item.type !== 'photo' || !copy?.width || !copy.height || !item.width || copy.width <= item.width) return item;
  const dims = displayDims({ width: copy.width, height: copy.height, angle: item.angle });
  return { ...item, fullUrl: displayUrl(copy.path, item.type, true, dims), srcSet: imageSrcSet(copy.path, item.type, true, dims) };
}
