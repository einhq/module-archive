import { type DragEvent, type PointerEvent, type RefObject, useCallback, useEffect, useRef, useState } from 'react';
import {
  panZoom,
  pinchGeometry,
  pinchZoom,
  TAP_MOVE_PX,
  wheelZoomScale,
  ZOOM_IDENTITY,
  zoomAt,
  type ZoomFrame,
  type ZoomPoint,
  type ZoomState,
} from '../lib/lightbox-zoom.ts';

/**
 * Zooming and panning a picture that fits its box (`object-fit: contain`), outside the lightbox:
 * the wheel zooms about the pointer, a drag pans and two fingers pinch, by the lightbox's geometry
 * (`lightbox-zoom`). `picture` is the image drawn, whose shape says how far it can be panned.
 * `box` and `handlers` go on the box, which takes no scrolling or dragging of its own. `onTap` is
 * called for a press that moved nothing, but for one on a button in the box.
 */
export function useZoomPan(picture: RefObject<HTMLImageElement | null>, onTap?: () => void) {
  const box = useRef<HTMLDivElement | null>(null);
  const [zoom, setZoom] = useState<ZoomState>(ZOOM_IDENTITY);
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const pointers = useRef(new Map<number, ZoomPoint>());
  const pinch = useRef<{ state: ZoomState; centre: ZoomPoint; distance: number } | null>(null);
  /** Where the press under way began, while it can still be a tap. */
  const tap = useRef<ZoomPoint | null>(null);
  const [dragging, setDragging] = useState(false);

  const frame = useCallback((): ZoomFrame => {
    const viewport = { width: box.current?.clientWidth ?? 0, height: box.current?.clientHeight ?? 0 };
    const image = picture.current;
    if (!image?.naturalWidth || !image.naturalHeight) return { viewport, content: viewport };
    const scale = Math.min(viewport.width / image.naturalWidth, viewport.height / image.naturalHeight);
    return { viewport, content: { width: image.naturalWidth * scale, height: image.naturalHeight * scale } };
  }, [picture]);

  /** A screen point relative to the box's centre, the frame the zoom geometry works in. */
  const focal = useCallback((clientX: number, clientY: number): ZoomPoint => {
    const bounds = box.current!.getBoundingClientRect();
    return { x: clientX - (bounds.left + bounds.width / 2), y: clientY - (bounds.top + bounds.height / 2) };
  }, []);

  // Native, not React's `onWheel`, which is passive: what is around the box must not scroll under the zoom.
  useEffect(() => {
    const element = box.current;
    if (!element) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const current = zoomRef.current;
      setZoom(zoomAt(current, focal(event.clientX, event.clientY), wheelZoomScale(current.scale, event.deltaY), frame()));
    };
    element.addEventListener('wheel', onWheel, { passive: false });
    return () => element.removeEventListener('wheel', onWheel);
  }, [focal, frame]);

  // A resized box (the dialog, the window) could leave a panned picture short of an edge.
  useEffect(() => {
    const element = box.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setZoom((current) => panZoom(current, 0, 0, frame())));
    observer.observe(element);
    return () => observer.disconnect();
  }, [frame]);

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if ((event.target as Element).closest('button')) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    tap.current = pointers.current.size === 1 ? { x: event.clientX, y: event.clientY } : null;
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      pinch.current = { state: zoomRef.current, ...pinchGeometry(focal(a.x, a.y), focal(b.x, b.y)) };
    }
    setDragging(true);
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const previous = pointers.current.get(event.pointerId);
    if (!previous) return;
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (tap.current && Math.hypot(event.clientX - tap.current.x, event.clientY - tap.current.y) >= TAP_MOVE_PX) tap.current = null;
    if (pointers.current.size === 2 && pinch.current) {
      const [a, b] = [...pointers.current.values()];
      setZoom(pinchZoom(pinch.current, pinchGeometry(focal(a.x, a.y), focal(b.x, b.y)), frame()));
      return;
    }
    setZoom((current) => panZoom(current, event.clientX - previous.x, event.clientY - previous.y, frame()));
  };

  const release = (event: PointerEvent<HTMLDivElement>) => {
    pointers.current.delete(event.pointerId);
    if (pointers.current.size < 2) pinch.current = null;
    if (pointers.current.size === 0) setDragging(false);
  };

  return {
    box,
    zoom,
    setZoom,
    dragging,
    frame,
    focal,
    handlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp: (event: PointerEvent<HTMLDivElement>) => {
        release(event);
        if (tap.current) onTap?.();
        tap.current = null;
      },
      onPointerCancel: (event: PointerEvent<HTMLDivElement>) => {
        release(event);
        tap.current = null;
      },
      onDragStart: (event: DragEvent) => event.preventDefault(),
    },
  };
}
