import type { DuplicatePage, DuplicateSet } from '@archive/media/api';
import { PageLoader } from '@ein/ui/components';
import { useLoadMoreSentinel } from '@ein/ui/hooks';
import { formatBytes, thumbnailUrl } from '@ein/ui/lib';
import { execCommand } from '@ein/ui/signals';
import { Alert, Text, UnstyledButton } from '@mantine/core';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { type CopyRow, photoTitle } from '../lib/copy-rows.ts';
import { namedSetsCommand } from '../lib/duplicate-sets.ts';
import { Picture } from './DecisionRow.tsx';

/** Photos read at a time: a screenful or two. */
const PAGE = 120;

/** The picture that stands for a photo: that of any of its files, whose bytes are the same. */
export const pictureOf = (set: DuplicateSet): string => {
  const members = [...set.existing, ...set.staged];
  const member = members.find((each) => each.thumbnails) ?? members[0];
  return thumbnailUrl(member.previewPath, member.thumbnails);
};

type Props = {
  /** The category's path. */
  scope: string;
  row: CopyRow;
  /** The photos left out, by key. */
  out: ReadonlyMap<string, DuplicateSet>;
  /** Leave a photo out, or take it in again. */
  onToggle: (set: DuplicateSet) => void;
};

/** All of a row's photos, read as they are scrolled to; a click leaves one out of what the row removes. */
export function CopySheet({ scope, row, out, onToggle }: Props) {
  const listed = row.keys.join('\n');
  const keys = useMemo(() => row.keys, [listed]);
  const [photos, setPhotos] = useState<DuplicateSet[]>([]);
  const [asked, setAsked] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef<AbortController | null>(null);

  /** Read the photos from the one at `from`; from the first, in place of those held. */
  const read = useCallback(async (from: number) => {
    latest.current?.abort();
    const run = new AbortController();
    latest.current = run;
    setLoading(true);
    setError(null);
    try {
      const page = await execCommand<DuplicatePage>(namedSetsCommand(scope, keys.slice(from, from + PAGE)), { signal: run.signal });
      if (run !== latest.current) return;
      setPhotos((held) => from === 0 ? page.sets : [...held, ...page.sets]);
      setAsked(from + PAGE);
    } catch (err) {
      if (run === latest.current) setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (run === latest.current) setLoading(false);
    }
  }, [scope, keys]);
  useEffect(() => {
    void read(0);
    return () => {
      latest.current?.abort();
      latest.current = null;
    };
  }, [read]);

  const sentinelRef = useLoadMoreSentinel(asked < keys.length && error === null, loading, useCallback(() => void read(asked), [read, asked]));
  const bytes = row.place === 'library' ? row.folder.bytes : row.set.bytes;

  return (
    <>
      <Text size='xs' c='dimmed' mb='xs'>Click a photo to leave it out. {formatBytes(bytes)} in all.</Text>
      <div className='mrx-copies'>
        {photos.map((set) => (
          <UnstyledButton key={set.key} className='mrx-copy' aria-pressed={out.has(set.key)} title={photoTitle(set)} onClick={() => onToggle(set)}>
            <Picture src={pictureOf(set)} alt={set.staged[0].name} />
            {out.has(set.key) && <span>Left out</span>}
          </UnstyledButton>
        ))}
      </div>
      {error && <Alert color='red' mt='xs'>{error}</Alert>}
      <div ref={sentinelRef} style={{ height: 1 }} />
      {loading && <PageLoader label='Reading the photos…' />}
    </>
  );
}
