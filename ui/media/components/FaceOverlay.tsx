/**
 * Face boxes drawn over the lightbox image.
 *
 * Boxes are fractions of the display frame, which is exactly what every derivative rendition
 * renders — so no dimensions are needed to place them. The catch is
 * `objectFit: contain`: the rendered picture is smaller than the element that holds it, and a
 * percentage against the element box would put every face in the wrong place. The rendered
 * content rect is therefore measured from the media's intrinsic size and the overlay is
 * positioned on *that*, recomputed whenever either can change.
 *
 * Every detected face is drawn, named or not: an unnamed one is the prompt to go and name
 * someone. Nothing is painted until a face is hovered, though — boxes standing over every
 * face are permanent clutter on the photo. They stay as invisible hit targets, and hovering
 * one (or a name in the sidebar) fades in that one alone; `pinned` keeps them all up, which
 * is also how they are reachable without a pointer.
 *
 * A shown name is a link, as the sidebar's names are: it opens the person, or the dialog that asks
 * who an unnamed one is. In edit mode a person's name opens that dialog too, for the one face: the
 * sidebar lists a person once, however many faces of the picture are theirs. Only a pinned box is a
 * link as a whole: unpinned, a box is part of the picture, so a double tap or double click that
 * lands on a face zooms instead of opening a person by accident. The lightbox's gestures leave
 * alone what is marked `data-face-link`.
 *
 * A name, and the editor's toolbar under a selected box, go under the box, or above it for a face
 * along the bottom edge, and stay inside the picture across (`placeBesideBox`).
 *
 * In edit mode every box is framed blue instead of white. A tag (a dashed box) keeps a move or
 * resize as soon as the drag ends, and a new box is saved then too, for its owner to ask who it is;
 * one that could not be saved stays, to try again. A detection moved or resized, which costs it its
 * vector, waits for Done or Cancel. The selected box has a small toolbar in the style of the
 * lightbox's: for what waits, a green check (Done) and × (Cancel), then a red bin (Remove, which
 * asks once more), and past a divider who the face is. It takes the keys: Enter is Done (or
 * confirms a remove), Delete removes (and again confirms it), Escape cancels or lets a selected face
 * go, as a click beside it does when nothing waits. While a face is selected, every other box
 * offers "Merge into this" in its middle: two boxes of the same face, such as an import's and a
 * detection, become the one chosen, and the selected one goes (`face-merge`). In the middle, not
 * beside the box as the rest: the boxes merged are close, often with their bottom edges in line,
 * and beside them it would lie on the selected box's own buttons. Pointing at it lights its box.
 */

import { TablerIcon } from '@ein/ui/components';
import { useContentRect } from '@ein/ui/hooks';
import { ActionIcon, Box, type BoxProps, Button, Divider, Group } from '@mantine/core';
import {
  type CSSProperties,
  type HTMLAttributes,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import type { FaceBox, MediaFace } from '../hooks/useMediaDetails.ts';
import { type DrawPoint, editFaceBox, type FaceBoxEdit, faceBoxFromDrag, placeBesideBox, sameFaceBox } from '../lib/face-draw.ts';

/** What the overlay needs about one face, whoever it belongs to. */
type FaceMark = {
  key: string;
  facePath: string;
  box: FaceBox;
  label: string;
  /** Person node path — present for a named face, absent for an unidentified one. */
  personPath?: string;
  personId?: string;
  personHoverKey?: string;
  named: boolean;
  /** A detected face that takes part in recognition; false for a tag (drawn dashed). */
  hasFace: boolean;
};

type BesideProps = Omit<BoxProps & HTMLAttributes<HTMLDivElement>, 'style'> & {
  /** The box it belongs to, which it is a child of, in fractions of `frame`. */
  box: FaceBox;
  frame: { width: number; height: number };
  /** The overlay's `scale`: it is drawn at 1/scale, so it keeps its size on a zoomed picture. */
  scale: number;
  /** The width of the box's border, which its children are placed inside of. */
  border: number;
  gap?: number;
  style?: (above: boolean) => CSSProperties;
  children: ReactNode;
};

/** Something shown beside a face box, measured and placed where it fits (`placeBesideBox`). */
function Beside({ box, frame, scale, border, gap = 0, style, children, ...props }: BesideProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    // Its own layout size, which the scale it is drawn at does not change.
    const measure = () =>
      setSize((last) => last.width === element.offsetWidth && last.height === element.offsetHeight ? last : { width: element.offsetWidth, height: element.offsetHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const place = placeBesideBox(box, frame, { width: size.width / scale, height: size.height / scale }, gap);
  return (
    <Box
      ref={ref}
      {...props}
      style={{
        position: 'absolute',
        left: place.left - box.x * frame.width - border,
        top: place.top - box.y * frame.height - border,
        transform: `scale(${1 / scale})`,
        transformOrigin: 'top left',
        ...style?.(place.above),
      }}
    >
      {children}
    </Box>
  );
}

/** A box's frame in Edit faces: blue rather than the viewer's white, so the mode shows on the picture itself. */
const EDIT_FRAME = 'rgba(77, 171, 247, 0.9)';

/** What a dashed box is, for its tooltip. */
const TAG_TITLE = 'Tag: a box with a name, not used to recognise faces';

type FaceOverlayProps = {
  /** The <img> or <video> the boxes belong over. */
  mediaRef: RefObject<HTMLImageElement | HTMLVideoElement | null>;
  faces: FaceMark[];
  /** Draw the boxes even when nothing is hovered — the toolbar/`f` toggle. */
  pinned: boolean;
  hoveredKey: string | null;
  /** A face drawn as if hovered, whatever is: the one a video follows. */
  followedKey?: string;
  onHover: (key: string | null) => void;
  /** Navigate to a person's page; given the route, the same one the sidebar's names use. */
  onOpenPerson: (route: string) => void;
  /** Ask who an unnamed person is, in the dialog the sidebar's names open; given their id. */
  onReviewUnknown: (personId: string) => void;
  /** Slideshow mode keeps pinned names but removes boxes and interactions. */
  labelsOnly?: boolean;
  /** Mirror the slideshow image motion so labels stay attached to faces. */
  motionClassName?: string;
  motionRunning?: boolean;
  /**
   * The lightbox zoom the overlay's parent is scaled by. The boxes are fractions of the
   * picture so they follow for free; borders, labels and handles are counter-scaled so a
   * 2px outline does not become a 10px one, and pointer positions are read back in layout
   * pixels, which is what the face-draw arithmetic and `rect` are in.
   */
  scale?: number;
  /** Desktop edit mode: the whole rendered picture becomes a drag surface. */
  drawing?: boolean;
  /** Edit mode selects an existing face without moving or resizing its box; new boxes stay adjustable. */
  fixedBoxes?: boolean;
  saving?: boolean;
  onCreateFace?: (box: FaceBox) => Promise<void>;
  onUpdateFace?: (facePath: string, box: FaceBox) => Promise<void>;
  onRemoveFace?: (facePath: string) => Promise<void>;
  /** Merge the selected face into another of the file's: `into` stays, the selected one goes. */
  onMergeFace?: (facePath: string, into: string) => Promise<void>;
  /** Ask who a face is, from its path: what edit mode's selected face and a named face's name there do, and a face with no person at all is opened with. */
  onChangePerson?: (facePath: string) => void;
  /** Ask who an unnamed face is, and whoever else its unidentified person is: what its name opens, when given. */
  onNameFace?: (facePath: string) => void;
  onDraftChange?: (ready: boolean) => void;
  /** The selected box takes Enter, Delete and Escape; false while something over the lightbox has the keyboard. */
  draftKeys?: boolean;
};

/** The per-face response flattened into the one shape the overlay draws. */
export function toFaceMarks(mediaFaces: MediaFace[]): FaceMark[] {
  return mediaFaces.map((face) => ({
    // `u-` is the key the sidebar's unidentified rows hover by: unnamed people and faces with no person.
    key: face.personName && !face.unnamed ? `f-${face.faceId}` : `u-${face.faceId}`,
    facePath: face.facePath,
    box: face.faceBox,
    label: face.personName ?? 'Unidentified',
    personPath: face.personPath,
    personId: face.personId,
    personHoverKey: face.personPath ? faceKeyForPerson(face.personPath) : undefined,
    named: Boolean(face.personName && !face.unnamed),
    hasFace: face.hasFace,
  }));
}

export function FaceOverlay(
  {
    mediaRef,
    faces,
    pinned,
    hoveredKey,
    followedKey,
    onHover,
    onOpenPerson,
    onReviewUnknown,
    labelsOnly = false,
    motionClassName,
    motionRunning = true,
    scale = 1,
    drawing = false,
    fixedBoxes = false,
    saving = false,
    onCreateFace,
    onUpdateFace,
    onRemoveFace,
    onMergeFace,
    onChangePerson,
    onNameFace,
    onDraftChange,
    draftKeys = true,
  }: FaceOverlayProps,
) {
  const rect = useContentRect(mediaRef);
  type DraftDrag = { pointerId: number; start: DrawPoint; current: DrawPoint; edit: FaceBoxEdit | 'draw'; initialBox?: FaceBox };
  type FaceDraft = { box: FaceBox; face?: FaceMark };
  const dragRef = useRef<DraftDrag | null>(null);
  const [drag, setDrag] = useState<DraftDrag | null>(null);
  const [pendingDraft, setPendingDraft] = useState<FaceDraft | null>(null);
  const [removeArmed, setRemoveArmed] = useState(false);

  useEffect(() => {
    if (drawing) return;
    dragRef.current = null;
    setDrag(null);
    setPendingDraft(null);
    setRemoveArmed(false);
    onDraftChange?.(false);
  }, [drawing, onDraftChange]);

  /** What a key does to the selected box, set each render; false when it is not the box's. */
  const draftKeyRef = useRef<(key: string) => boolean>(() => false);
  useEffect(() => {
    if (!drawing || !draftKeys) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if ((event.target as HTMLElement | null)?.closest?.('input, textarea, select, [contenteditable="true"]')) return;
      if (!draftKeyRef.current(event.key)) return;
      // Before the lightbox's own keys, which would leave edit mode on Escape.
      event.preventDefault();
      event.stopPropagation();
    };
    globalThis.addEventListener('keydown', onKey, true);
    return () => globalThis.removeEventListener('keydown', onKey, true);
  }, [drawing, draftKeys]);

  if (!rect || (faces.length === 0 && !drawing)) return null;

  // Pinned, drawing and the slideshow show every face; otherwise only the hovered one is drawn.
  const allShown = labelsOnly || drawing || pinned;
  const linked = pinned && !drawing && !labelsOnly;
  // What a click on a face's name, or on a pinned box, does: what a click on the name in the sidebar
  // does, but for a named face in edit mode, which is asked about alone.
  const openFace = (face: FaceMark) => {
    if (saving) return;
    // Another box selected is let go, so the arrows step on afterwards; what waits for Done or Cancel stays.
    if (pendingDraft && !draftPending) cancelDraft();
    if (drawing && face.named && onChangePerson) return onChangePerson(face.facePath);
    // The route takes the person's directory name. Neither `personPath` itself (a VFS path no page
    // answers to) nor `personId` (the node's ULID, which the person page cannot look up) will do.
    if (face.named && face.personPath) onOpenPerson(`/people/${encodeURIComponent(face.personPath.split('/').pop() ?? face.personPath)}`);
    else if (onNameFace) onNameFace(face.facePath);
    else if (face.personId) onReviewUnknown(face.personId);
    else onChangePerson?.(face.facePath);
  };
  const pointIn = (event: ReactPointerEvent<HTMLElement>): DrawPoint => {
    // The bounding rect is in transformed screen pixels; `rect` is not.
    const bounds = event.currentTarget.getBoundingClientRect();
    return { x: (event.clientX - bounds.left) / scale, y: (event.clientY - bounds.top) / scale };
  };
  const px = (value: number) => value / scale;
  const draftBox = pendingDraft?.box ?? (drag?.edit === 'draw' ? faceBoxFromDrag(drag.start, drag.current, rect, 0) : null);
  const draftAdjustable = pendingDraft !== null && !(fixedBoxes && pendingDraft.face);
  // What waits for Done or Cancel: a new box that could not be saved, or a detection moved or resized, which would lose its
  // vector. A tag's move is kept at once.
  const draftPending = pendingDraft !== null &&
    (!pendingDraft.face || (pendingDraft.face.hasFace && !sameFaceBox(pendingDraft.box, pendingDraft.face.box)));
  // The selected face as it is now, so a change of person shows while it stays selected.
  const draftFace = pendingDraft?.face && (faces.find((face) => face.facePath === pendingDraft.face!.facePath) ?? pendingDraft.face);

  const startDrawing = (event: ReactPointerEvent<HTMLElement>) => {
    if (!drawing || saving || event.button !== 0) return;
    // A face's name is a link here too: its click opens the face, and selects nothing.
    if ((event.target as HTMLElement).closest('[data-face-draft-action], [data-face-link]')) return;
    event.preventDefault();
    event.stopPropagation();
    const point = pointIn(event);
    const handle = (event.target as HTMLElement).closest<HTMLElement>('[data-face-handle]')?.dataset.faceHandle as FaceBoxEdit | undefined;
    const onDraft = (event.target as HTMLElement).closest('[data-face-draft]');
    const facePath = (event.target as HTMLElement).closest<HTMLElement>('[data-face-path]')?.dataset.facePath;
    const selectedFace = facePath ? faces.find((face) => face.facePath === facePath) : undefined;
    const initialBox = handle || onDraft ? pendingDraft?.box : selectedFace?.box;
    const edit = initialBox ? handle ?? 'move' : 'draw';
    if (pendingDraft && edit === 'draw') {
      // Beside a selected face, a press lets it go and may draw the next box; what waits for Done or Cancel stays.
      if (draftPending) return;
      cancelDraft();
    }
    if (selectedFace && selectedFace.facePath) {
      setPendingDraft({ box: selectedFace.box, face: selectedFace });
      setRemoveArmed(false);
      onDraftChange?.(true);
    }
    // A fixed box is selected, never dragged.
    if (fixedBoxes && edit !== 'draw' && (selectedFace || pendingDraft?.face)) return;
    const next: DraftDrag = { pointerId: event.pointerId, start: point, current: point, edit, initialBox };
    dragRef.current = next;
    setDrag(next);
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const moveDrawing = (event: ReactPointerEvent<HTMLElement>) => {
    const current = dragRef.current;
    if (!drawing || !current || current.pointerId !== event.pointerId) return;
    event.preventDefault();
    const next = { ...current, current: pointIn(event) };
    dragRef.current = next;
    setDrag(next);
    if (current.edit !== 'draw' && current.initialBox) {
      const box = editFaceBox(current.initialBox, current.start, next.current, rect, current.edit);
      setPendingDraft((draft) => draft ? { ...draft, box } : draft);
    }
  };
  const finishDrawing = (event: ReactPointerEvent<HTMLElement>) => {
    const current = dragRef.current;
    if (!drawing || !current || current.pointerId !== event.pointerId) return;
    event.preventDefault();
    event.stopPropagation();
    const point = pointIn(event);
    dragRef.current = null;
    setDrag(null);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    if (current.edit !== 'draw' && current.initialBox) {
      const box = editFaceBox(current.initialBox, current.start, point, rect, current.edit);
      setPendingDraft((draft) => draft ? { ...draft, box } : draft);
      // A tag keeps a move or resize at once; a detection, whose vector it costs, waits for Done.
      const face = pendingDraft?.face;
      if (face && !face.hasFace && !sameFaceBox(box, face.box)) void saveMoved(face, box);
      return;
    }
    const box = faceBoxFromDrag(current.start, point, rect);
    if (!box) return;
    const draft = { box };
    setPendingDraft(draft);
    setRemoveArmed(false);
    onDraftChange?.(true);
    void saveDraft(draft);
  };
  const saveDraft = async (draft = pendingDraft) => {
    if (!draft) return;
    try {
      if (draft.face?.facePath) {
        // Selecting a face to change who it is leaves its box where it was: nothing to save.
        if (!sameFaceBox(draft.box, draft.face.box)) {
          if (!onUpdateFace) return;
          await onUpdateFace(draft.face.facePath, draft.box);
        }
      } else {
        if (!onCreateFace) return;
        await onCreateFace(draft.box);
      }
      setPendingDraft(null);
      setRemoveArmed(false);
      onDraftChange?.(false);
    } catch {
      // The owner renders the command error; keep the editable draft available for a retry.
    }
  };
  /** Store a saved face's new box, and keep it selected with that box; back to the stored one when it fails. */
  const saveMoved = async (face: FaceMark, box: FaceBox) => {
    if (!onUpdateFace) return;
    const keep = (to: FaceBox, stored: FaceBox) =>
      setPendingDraft((draft) => draft?.face?.facePath === face.facePath ? { box: to, face: { ...draft.face, box: stored } } : draft);
    try {
      await onUpdateFace(face.facePath, box);
      keep(box, box);
    } catch {
      // The owner renders the command error.
      keep(face.box, face.box);
    }
  };
  const cancelDraft = () => {
    dragRef.current = null;
    setDrag(null);
    setPendingDraft(null);
    setRemoveArmed(false);
    onDraftChange?.(false);
  };
  const removeDraft = async () => {
    const facePath = pendingDraft?.face?.facePath;
    // A box not saved yet has nothing to remove: it goes, as Cancel does.
    if (pendingDraft && !pendingDraft.face) return cancelDraft();
    if (!facePath || !onRemoveFace) return;
    if (!removeArmed) {
      setRemoveArmed(true);
      return;
    }
    try {
      await onRemoveFace(facePath);
      setPendingDraft(null);
      setRemoveArmed(false);
      onDraftChange?.(false);
    } catch {
      // The owner renders the command error; keep the face selected for a retry.
    }
  };
  const mergeInto = async (into: string) => {
    const facePath = pendingDraft?.face?.facePath;
    if (!facePath || !onMergeFace) return;
    try {
      await onMergeFace(facePath, into);
      setPendingDraft(null);
      setRemoveArmed(false);
      onDraftChange?.(false);
    } catch {
      // The owner renders the command error; keep the face selected for a retry.
    }
  };

  /** "Merge into this", in the middle of the box it merges into; just its icon when the box is too narrow for the words. */
  const mergeButton = (face: FaceMark) => {
    const title = `Keep this box and remove the selected one (${draftFace?.label}); a name given by hand comes along`;
    const common = {
      'data-face-draft-action': true,
      'data-face-merge': face.facePath,
      title,
      disabled: saving,
      onPointerDown: (event: ReactPointerEvent) => event.stopPropagation(),
      onClick: () => void mergeInto(face.facePath),
    };
    // On screen, whatever the zoom: the button is drawn at 1/scale.
    const wide = face.box.width * rect.width * scale >= 120;
    return (
      <Box
        style={{
          position: 'absolute',
          left: '50%',
          top: '50%',
          transform: `translate(-50%, -50%) scale(${1 / scale})`,
          whiteSpace: 'nowrap',
        }}
      >
        {wide
          ? (
            <Button {...common} size='compact-xs' variant='default' leftSection={<TablerIcon name='arrow-merge' size={13} />}>
              Merge into this
            </Button>
          )
          : (
            <ActionIcon {...common} size='md' variant='default' aria-label='Merge into this'>
              <TablerIcon name='arrow-merge' size={15} />
            </ActionIcon>
          )}
      </Box>
    );
  };

  draftKeyRef.current = (key) => {
    if (!pendingDraft || drag) return false;
    if (key === 'Escape') {
      if (!saving) cancelDraft();
    } else if (key === 'Enter') {
      if (!saving) void (removeArmed ? removeDraft() : saveDraft());
    } else if (key === 'Delete' || key === 'Backspace') {
      if (!saving) void removeDraft();
    } else return false;
    return true;
  };
  const border = px(2);

  return (
    <Box
      data-face-overlay
      data-labels-only={labelsOnly || undefined}
      data-face-drawing={drawing || undefined}
      className={motionClassName}
      // The overlay itself must not eat clicks meant for the video controls underneath; only
      // the boxes take pointer events back.
      style={{
        position: 'absolute',
        // The slideshow crossfade keeps its incoming photo at z-index 1. Keep the face
        // layer above that photo as well as the outgoing frame beneath it.
        zIndex: 2,
        left: rect.left,
        top: rect.top,
        width: rect.width,
        height: rect.height,
        pointerEvents: drawing ? 'auto' : 'none',
        cursor: drawing ? 'crosshair' : undefined,
        touchAction: drawing ? 'none' : undefined,
        userSelect: drawing ? 'none' : undefined,
        animationPlayState: motionRunning ? 'running' : 'paused',
      }}
      // A click while drawing ends a drag on the picture, not a click on it: a video under the
      // overlay would play, or a double click go fullscreen.
      onClick={drawing ? (event) => event.stopPropagation() : undefined}
      onDoubleClick={drawing ? (event) => event.stopPropagation() : undefined}
      onPointerDown={startDrawing}
      onPointerMove={moveDrawing}
      onPointerUp={finishDrawing}
      onPointerCancel={(event) => {
        if (dragRef.current?.pointerId !== event.pointerId) return;
        dragRef.current = null;
        setDrag(null);
      }}
    >
      {faces.map((face) => {
        const active = hoveredKey === face.key || hoveredKey === face.personHoverKey || followedKey === face.key;
        // By path: the key changes with the person, when a face is named or loses its name.
        const selected = pendingDraft?.face?.facePath === face.facePath;
        const shown = allShown || active;
        // A face with no person is asked about by its own path, when whoever looks may answer.
        const opens = !labelsOnly && (face.named ? Boolean(face.personPath) : Boolean(face.personId) || Boolean(onNameFace) || Boolean(onChangePerson));
        // Only a name on show is a link: a hidden one under a finger, which hovers nothing, is not.
        const nameLink = opens && shown && !linked;
        // Another face while one is selected: the box it may be merged into.
        const mergeTarget = drawing && !selected && Boolean(draftFace) && Boolean(onMergeFace);
        const label = (
          <Beside
            box={face.box}
            frame={rect}
            scale={scale}
            border={border}
            data-face-link={nameLink || undefined}
            onClick={nameLink ? () => openFace(face) : undefined}
            style={(above) => ({
              // Padding rather than a margin: the pointer crossing from the box to its name stays
              // on the face, and the name stays shown.
              [above ? 'paddingBottom' : 'paddingTop']: 4,
              cursor: nameLink ? 'pointer' : undefined,
            })}
          >
            <Box
              style={{
                padding: '1px 6px',
                borderRadius: 4,
                whiteSpace: 'nowrap',
                fontSize: 12,
                lineHeight: 1.5,
                background: 'var(--mrx-scrim)',
                color: face.named ? 'white' : 'var(--mantine-color-dimmed)',
                opacity: !shown ? 0 : active ? 1 : labelsOnly ? 0.85 : 0.55,
                transition: 'opacity 120ms',
              }}
            >
              {face.label}
            </Box>
          </Beside>
        );

        const boxStyle: React.CSSProperties = {
          position: 'absolute',
          left: `${face.box.x * 100}%`,
          top: `${face.box.y * 100}%`,
          width: `${face.box.width * 100}%`,
          height: `${face.box.height * 100}%`,
          // Invisible until something is hovered, but always a hit target — that is what makes
          // an unmarked photo reveal its faces when the pointer wanders over one.
          border: labelsOnly
            ? `${px(2)}px solid transparent`
            : `${px(2)}px ${face.hasFace ? 'solid' : 'dashed'} ${!shown ? 'transparent' : active ? 'var(--mrx-accent)' : drawing ? EDIT_FRAME : 'rgba(255,255,255,0.7)'}`,
          borderRadius: px(3),
          boxShadow: !labelsOnly && active ? '0 0 0 9999px rgba(0,0,0,0.25)' : undefined,
          pointerEvents: labelsOnly ? 'none' : 'auto',
          cursor: drawing ? (fixedBoxes ? 'pointer' : 'move') : linked && opens ? 'pointer' : undefined,
          visibility: selected ? 'hidden' : undefined,
          // Above the selected box, which is drawn after the faces and often holds this one: an
          // import's loose box around a detection's tight one.
          zIndex: mergeTarget ? 1 : undefined,
          // Entering slideshow must drop the boxes immediately; carrying the normal
          // border transition over would leave a brief outline around each label.
          transition: labelsOnly ? 'none' : 'border-color 120ms, box-shadow 120ms',
          // A photo's faces arrive a moment after the photo itself; ease them in rather than pop.
          animation: 'mrx-fade-in 150ms ease-out',
        };

        return (
          <Box
            data-face-mark={face.key}
            data-face-path={face.facePath || undefined}
            data-face-link={(linked && opens) || undefined}
            data-tag={face.hasFace ? undefined : true}
            title={face.hasFace || labelsOnly ? undefined : TAG_TITLE}
            key={face.key}
            style={boxStyle}
            // A finger points at nothing: a tap would leave the face lit, the picture dimmed around it.
            onPointerEnter={(event) => event.pointerType !== 'touch' && onHover(face.key)}
            onPointerLeave={(event) => event.pointerType !== 'touch' && onHover(null)}
            onClick={linked && opens ? () => openFace(face) : undefined}
          >
            {label}
            {mergeTarget && mergeButton(face)}
          </Box>
        );
      })}
      {drawing && draftBox && (
        <Box
          data-face-draft
          style={{
            position: 'absolute',
            left: `${draftBox.x * 100}%`,
            top: `${draftBox.y * 100}%`,
            width: `${draftBox.width * 100}%`,
            height: `${draftBox.height * 100}%`,
            border: `${px(2)}px solid var(--mrx-accent)`,
            borderRadius: px(3),
            background: 'rgba(0, 0, 0, 0.18)',
            boxShadow: `0 0 0 ${px(1)}px rgba(0, 0, 0, 0.65)`,
            cursor: draftAdjustable ? 'move' : pendingDraft ? undefined : 'crosshair',
          }}
        >
          {draftAdjustable && (['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'] as const).map((handle) => {
            const positions: Record<Exclude<FaceBoxEdit, 'move'>, React.CSSProperties> = {
              nw: { left: 0, top: 0 },
              n: { left: '50%', top: 0 },
              ne: { left: '100%', top: 0 },
              e: { left: '100%', top: '50%' },
              se: { left: '100%', top: '100%' },
              s: { left: '50%', top: '100%' },
              sw: { left: 0, top: '100%' },
              w: { left: 0, top: '50%' },
            };
            const cursors: Record<Exclude<FaceBoxEdit, 'move'>, string> = {
              nw: 'nwse-resize',
              n: 'ns-resize',
              ne: 'nesw-resize',
              e: 'ew-resize',
              se: 'nwse-resize',
              s: 'ns-resize',
              sw: 'nesw-resize',
              w: 'ew-resize',
            };
            return (
              <Box
                key={handle}
                data-face-handle={handle}
                style={{
                  position: 'absolute',
                  ...positions[handle],
                  width: px(12),
                  height: px(12),
                  border: `${px(2)}px solid var(--mrx-accent)`,
                  borderRadius: '50%',
                  background: 'white',
                  transform: 'translate(-50%, -50%)',
                  cursor: cursors[handle],
                  // Above the boxes it may be merged into, which are raised above the selected box.
                  zIndex: 2,
                }}
              />
            );
          })}
          {/* A new box being saved has nothing to press yet. */}
          {pendingDraft && (pendingDraft.face || !saving) && (
            <Beside
              box={pendingDraft.box}
              frame={rect}
              scale={scale}
              border={border}
              gap={px(8)}
              data-face-draft-action
              style={() => ({ zIndex: 2 })}
              onPointerDown={(event) => event.stopPropagation()}
            >
              <Group
                data-face-toolbar
                gap={2}
                wrap='nowrap'
                p={3}
                style={{ borderRadius: 'var(--mantine-radius-md)', background: 'rgba(0, 0, 0, 0.55)', backdropFilter: 'blur(4px)' }}
              >
                {draftPending && (
                  <ActionIcon
                    variant='subtle'
                    color='gray'
                    size='md'
                    title={pendingDraft.face ? 'Done (Enter): the moved face becomes a tag and no longer helps recognition' : 'Done (Enter)'}
                    aria-label='Done'
                    loading={saving}
                    onClick={() => void saveDraft()}
                  >
                    <TablerIcon name='check' size={17} color='var(--mantine-color-green-5)' />
                  </ActionIcon>
                )}
                {draftPending && (
                  <ActionIcon variant='subtle' color='gray' size='md' title='Cancel (Esc)' aria-label='Cancel' disabled={saving} onClick={cancelDraft}>
                    <TablerIcon name='x' size={17} color='white' />
                  </ActionIcon>
                )}
                {pendingDraft.face && (removeArmed
                  ? (
                    <Button
                      size='compact-sm'
                      color='red'
                      leftSection={<TablerIcon name='trash' size={15} />}
                      title='Confirm remove (Delete or Enter)'
                      disabled={saving}
                      onClick={() => void removeDraft()}
                    >
                      Remove?
                    </Button>
                  )
                  : (
                    <ActionIcon variant='subtle' color='gray' size='md' title='Remove (Delete)' aria-label='Remove' disabled={saving} onClick={() => void removeDraft()}>
                      <TablerIcon name='trash' size={17} color='var(--mantine-color-red-5)' />
                    </ActionIcon>
                  ))}
                {draftFace && onChangePerson && (
                  <>
                    <Divider orientation='vertical' mx={2} color='rgba(255, 255, 255, 0.35)' />
                    <Button
                      size='compact-sm'
                      variant='subtle'
                      color='gray'
                      title='Change who this is'
                      disabled={saving}
                      styles={{ label: { color: draftFace.named ? 'white' : 'var(--mantine-color-dimmed)', fontWeight: 500 } }}
                      onClick={() => onChangePerson(draftFace.facePath)}
                    >
                      {draftFace.label}
                    </Button>
                  </>
                )}
              </Group>
            </Beside>
          )}
        </Box>
      )}
    </Box>
  );
}

/** Exported for the sidebar, so hovering a name lights up the same box. */
export const faceKeyForPerson = (personPath: string) => `p-${personPath}`;
