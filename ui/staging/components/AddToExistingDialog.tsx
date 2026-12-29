import type { StagingCandidate } from '@archive/staging/api';
import { Dialog } from '@ein/ui/components';
import { Loader, Text } from '@mantine/core';
import { useMemo } from 'react';
import { useGroupDetails } from '../hooks/useGroupDetails.ts';
import type { GroupRow } from '../hooks/useGroupIndex.ts';
import type { AlbumTarget } from '../lib/destinations.ts';
import { cardTitle } from '../lib/group-title.ts';
import { isLaneGroup } from '../lib/lanes.ts';
import { albumFacts, AlbumFinder, AlbumOffer } from './AlbumOffer.tsx';

type Props = {
  /** The group whose suggestions are shown; none: the dialog is closed. */
  row: GroupRow | null;
  /** What Move here files, in words: the group's photos, or those of it selected. */
  what?: string;
  onClose: () => void;
  onMove: (album: AlbumTarget) => void;
  /** "Not this album": the group is matched again without the candidate. */
  onReject: (candidate: StagingCandidate) => void;
};

/**
 * Add to existing (on a Sort card): the library albums the group was matched to, best first, each with
 * how likely and why, a row of its own pictures nearest the group's days, Move here, and Not this
 * album; and a search by name for any other album the reader may file into, shown the same way.
 * A picture opens in the lightbox over the dialog; an album's link opens it in another tab.
 */
export function AddToExistingDialog({ row, what, onClose, onMove, onReject }: Props) {
  const details = useGroupDetails(useMemo(() => row ? [row] : [], [row]));
  const detail = row ? details.get(row.path) : undefined;
  const candidates = detail?.candidates ?? [];
  const matched = row?.staging.matchedAt !== undefined;
  const lane = row !== null && isLaneGroup(row);

  return (
    <Dialog
      opened={row !== null}
      onClose={onClose}
      title={row ? `Add “${cardTitle(row.title)}” to an existing album` : 'Add to an existing album'}
      subtitle={what}
      icon='library-plus'
      pattern='album'
      size='lg'
    >
      <AlbumFinder
        key={row?.name}
        opened={row !== null}
        suggested={new Set(candidates.map((candidate) => candidate.album.path))}
        timeStart={row?.timeStart}
        timeEnd={row?.timeEnd}
        onMove={onMove}
      >
        {lane
          ? <Text size='sm' c='dimmed' px='xs'>Its days are matched to albums one by one: expand it to see them, or find an album by name above.</Text>
          : !matched
          ? <Text size='sm' c='dimmed' px='xs'>It has not been compared with the library yet. Find an album by name above.</Text>
          : !detail
          ? <Loader size='sm' mx='auto' my='md' />
          : candidates.length === 0 && <Text size='sm' c='dimmed' px='xs'>No album in the library fits it well. Find one by name above.</Text>}
        {candidates.map((candidate) => (
          <AlbumOffer
            key={candidate.album.path}
            album={{ path: candidate.album.path, title: candidate.album.title }}
            timeStart={row?.timeStart}
            timeEnd={row?.timeEnd}
            detail={albumFacts(candidate.album)}
            p={candidate.p}
            reasons={candidate.reasons}
            writable={candidate.album.writable}
            onMove={() => onMove({ path: candidate.album.path, title: candidate.album.title })}
            onReject={() => onReject(candidate)}
          />
        ))}
      </AlbumFinder>
    </Dialog>
  );
}
