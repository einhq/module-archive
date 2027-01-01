import type { DuplicateMember } from '@archive/media/api';
import { TablerIcon } from '@ein/ui/components';
import { mediaItemFrom, posterUrl } from '@ein/ui/lib';
import type { MediaItem } from '@ein/ui/signals';
import { ActionIcon, Button } from '@mantine/core';
import { type ReactNode, type RefObject, useEffect, useRef, useState } from 'react';
import { useZoomPan } from '../../media/hooks/useZoomPan.ts';
import { lightboxPhotoSources } from '../../media/lib/lightbox-image.ts';
import { isZoomed, toggleZoom, ZOOM_IDENTITY, zoomedSizes, type ZoomState } from '../../media/lib/lightbox-zoom.ts';
import { measures } from '../lib/versions.ts';

const itemOf = (member: DuplicateMember): MediaItem =>
  mediaItemFrom({
    path: member.previewPath,
    mimetype: member.mimetype,
    width: member.width,
    height: member.height,
    duration: member.duration,
    animated: member.animated,
    hasDerivatives: member.thumbnails,
  });

/** Whether a version is played rather than looked at. */
const isPlayed = (member: DuplicateMember): boolean => itemOf(member).type !== 'photo';

type Props = {
  members: readonly DuplicateMember[];
  /** What each is called on its button. */
  names: readonly string[];
  /** Which is shown, by its rank. */
  shown: number;
  onShow: (at: number) => void;
};

/**
 * A photo's versions, large and in the same place, one of them shown: a click shows the next, and
 * they are zoomed and moved together, so what differs between them is what changes. Videos and
 * recordings play, each from the moment the one before it was at.
 */
export function VersionStage(props: Props) {
  return props.members.some(isPlayed) ? <Players {...props} /> : <Pictures {...props} />;
}

function Pictures({ members, names, shown, onShow }: Props) {
  const picture = useRef<HTMLImageElement | null>(null);
  const { box, zoom, setZoom, dragging, frame, handlers } = useZoomPan(picture, () => onShow((shown + 1) % members.length));
  useEffect(() => box.current?.focus({ preventScroll: true }), []);
  const zoomed = isZoomed(zoom);
  return (
    <div
      ref={box}
      className='mrx-through-stage'
      tabIndex={0}
      data-autofocus
      aria-label={`${names[shown]}. A click shows the next version.`}
      {...handlers}
      style={{ cursor: zoomed ? (dragging ? 'grabbing' : 'grab') : 'pointer' }}
    >
      {members.map((member, at) => <VersionPicture key={member.id} member={member} zoom={zoom} imageRef={at === shown ? picture : undefined} />)}
      <Switch members={members} names={names} shown={shown} onShow={onShow}>
        <ActionIcon
          variant='subtle'
          color='gray'
          aria-label={zoomed ? 'Fit the picture' : 'Zoom in'}
          aria-pressed={zoomed}
          onClick={() => setZoom(toggleZoom(zoom, { x: 0, y: 0 }, frame()))}
        >
          <TablerIcon name={zoomed ? 'zoom-out' : 'zoom-in'} size={18} />
        </ActionIcon>
      </Switch>
    </div>
  );
}

/** One version, over the others: it is drawn all the time and only shown with `imageRef`, so that showing it takes no moment. */
function VersionPicture({ member, zoom, imageRef }: { member: DuplicateMember; zoom: ZoomState; imageRef: RefObject<HTMLImageElement | null> | undefined }) {
  const [failed, setFailed] = useState(false);
  const sources = lightboxPhotoSources(itemOf(member), 0);
  const { src, srcSet } = failed && sources.fallback ? sources.fallback : sources.primary;
  return (
    <img
      ref={imageRef}
      className='mrx-through-version'
      data-shown={imageRef ? true : undefined}
      src={src}
      {...(srcSet ? { srcSet, sizes: zoomedSizes(zoom.scale) } : {})}
      alt={imageRef ? member.name : ''}
      draggable={false}
      onError={() => setFailed(true)}
      style={{ transform: `translate(${zoom.x}px, ${zoom.y}px) scale(${zoom.scale})` }}
    />
  );
}

/** The versions of the photo that comes next, fetched ahead so that they are there at once. */
export function VersionsAhead({ members }: { members: readonly DuplicateMember[] }) {
  if (members.some(isPlayed)) return null;
  return <div hidden>{members.map((member) => <VersionPicture key={member.id} member={member} zoom={ZOOM_IDENTITY} imageRef={undefined} />)}</div>;
}

function Players({ members, names, shown, onShow }: Props) {
  const players = useRef<(HTMLMediaElement | null)[]>([]);
  const before = useRef(shown);
  // The version shown goes on where the one before it was.
  useEffect(() => {
    const from = players.current[before.current], to = players.current[shown];
    before.current = shown;
    if (!from || !to || from === to) return;
    to.currentTime = from.currentTime;
    if (from.paused) return;
    from.pause();
    to.play().catch(() => {});
  }, [shown]);
  return (
    <div className='mrx-through-stage'>
      {members.map((member, at) => {
        const item = itemOf(member);
        const ref = (element: HTMLMediaElement | null) => {
          players.current[at] = element;
        };
        return item.type === 'video'
          ? (
            <video
              key={member.id}
              ref={ref}
              className='mrx-through-version'
              data-shown={at === shown || undefined}
              src={item.fullUrl}
              poster={posterUrl(item.path, 'video', item.hasDerivatives) || undefined}
              preload='metadata'
              controls
              playsInline
            />
          )
          : (
            <div key={member.id} className='mrx-through-version mrx-through-recording' data-shown={at === shown || undefined}>
              <img src={item.thumbnailUrl} alt='' />
              <audio ref={ref} src={item.fullUrl} preload='metadata' controls />
            </div>
          );
      })}
      <Switch members={members} names={names} shown={shown} onShow={onShow} />
    </div>
  );
}

/** A button for each version, that of the one shown pressed. How each measures is among the facts too, so that is left out where there is no room for it. */
function Switch({ members, names, shown, onShow, children }: Props & { children?: ReactNode }) {
  return (
    <div className='mrx-through-switch' data-many={members.length > 2 || undefined}>
      {members.map((member, at) => (
        <Button
          key={member.id}
          size='xs'
          variant='subtle'
          color='gray'
          aria-pressed={at === shown}
          style={{ flex: 'none' }}
          onClick={() => onShow(at)}
        >
          {names[at]}
          {!names[at].endsWith('px') && measures(member) && <span className='mrx-through-measures'>, {measures(member)}</span>}
        </Button>
      ))}
      {children}
    </div>
  );
}
