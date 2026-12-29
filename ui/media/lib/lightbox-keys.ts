/**
 * Whether Space and `k` pressed at `target` are the lightbox's player's: on the frame around the
 * lightbox, or anywhere in it but its details, whose own buttons and transcript cues keep their Space.
 */
export const inLightbox = (target: Element): boolean => {
  if (target.querySelector('[data-lightbox-media-path]') !== null) return true;
  return target.closest('[data-lightbox-media-path]') !== null && target.closest('[data-media-sidebar]') === null;
};
