import type { StagingCategoryInfo, StagingCategoryStatus, TakeoutAlbumFileAnswer } from '@archive/staging/api';
import { Dialog, EmptyState, PageLoader, TablerIcon } from '@ein/ui/components';
import { type NewAccess, tellSetUp, useLoadMoreSentinel } from '@ein/ui/hooks';
import { execCommand, notify } from '@ein/ui/signals';
import { Alert, Box, Button, Checkbox, Group, Stack, Text } from '@mantine/core';
import { useEffect, useRef, useState } from 'react';
import { type AlbumSetup, type AlbumStart, finishMade } from '../../media/hooks/useAlbumDraft.ts';
import { daysOf } from '../../media/lib/album-details.ts';
import { type GroupDecisionsHandle, useGroupDecisionState } from '../hooks/useGroupDecisions.ts';
import { useTakeoutAlbums } from '../hooks/useTakeoutAlbums.ts';
import type { AlbumTarget } from '../lib/destinations.ts';
import {
  addCommand,
  ALBUMS,
  albumWord,
  createChunks,
  createCommand,
  filedWords,
  filingHint,
  hasPhotos,
  ignoreCommands,
  type TakeoutRow,
  whereabouts,
} from '../lib/takeout-rows.ts';
import { albumFacts, AlbumFinder, AlbumOffer } from './AlbumOffer.tsx';
import { CreateAlbumDialog } from '../../media/components/CreateAlbumDialog.tsx';
import { CreateAlbumsDialog } from './CreateAlbumsDialog.tsx';
import { TakeoutAlbumRow } from './TakeoutAlbumRow.tsx';

type Props = {
  category: StagingCategoryInfo;
  /** How many of its albums are ignored; undefined until the category is counted. */
  ignoredCount: StagingCategoryStatus['takeoutAlbums']['ignored'] | undefined;
  /** The page's decisions about the category's albums, which go on when the tab is left. */
  decisions: GroupDecisionsHandle<TakeoutRow>;
  /** Albums were ignored or brought back, so the category's numbers changed. */
  onChanged: () => void;
};

const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error);

/** Give the albums a run made the access chosen for them all; answers whether the run can still be undone, which finds no pictures hidden from the reader. */
const giveAccess = async (made: readonly AlbumTarget[], access: NewAccess): Promise<boolean> => {
  let undoable = true;
  for (const { path, title } of made) {
    const outcome = await access.apply(path).catch((error) => ({ gone: false, error: messageOf(error) }));
    tellSetUp(title, outcome);
    if (outcome.gone) undoable = false;
  }
  return undoable;
};

/**
 * The Google albums tab: the albums of the Google Photos exports staged in a category
 * (`takeout-album list`), newest first, wherever their photos are by now. **Create album** makes one a
 * library album, and **Add to existing…** puts its photos in one that is there: those still in staging
 * are filed, those the library has are linked. **Ignore** leaves it out. With several checked, all of
 * them are made at once, each an album of its own, or ignored. Each decision goes through the
 * page's `decisions`, with Undo in its message and on the Done tab. The ignored ones are folded below
 * the list, each with Bring back.
 */
export function GoogleAlbumsTab({ category, ignoredCount = 0, decisions, onChanged }: Props) {
  const list = useTakeoutAlbums(category.path, 'open');
  const { pending, failures, backlog } = useGroupDecisionState(decisions);
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [creating, setCreating] = useState<{ row: TakeoutRow; start: AlbumStart } | null>(null);
  const [adding, setAdding] = useState<TakeoutRow | null>(null);
  const [several, setSeveral] = useState<TakeoutRow[] | null>(null);
  const [ignoredShown, setIgnoredShown] = useState(false);
  const ignored = useTakeoutAlbums(category.path, 'ignored', ignoredShown);

  const { leave, back, reload } = list;
  useEffect(() => decisions.open({ remove: leave, reread: back, moveTo: () => {}, announce: () => {} }), [decisions, leave, back]);

  // Albums share photos, so what the others say of theirs is read again once the decisions rest.
  const worked = useRef(false);
  useEffect(() => {
    if (backlog > 0) worked.current = true;
    else if (worked.current) {
      worked.current = false;
      reload();
    }
  }, [backlog, reload]);

  const sentinelRef = useLoadMoreSentinel(list.more && list.error === null, list.loading, list.loadMore);

  const rows = (list.rows ?? []).filter((row) => !pending.has(row.name));
  const picked = rows.filter((row) => selected.has(row.name));
  const makeable = picked.filter(hasPhotos);

  const create = (row: TakeoutRow, setup: AlbumSetup) =>
    decisions.decide<TakeoutAlbumFileAnswer>({
      row,
      whole: true,
      command: createCommand(row.path, { name: setup.title, access: setup.access }),
      label: `Making “${setup.title}”`,
      failed: `Couldn't make “${setup.title}”`,
      after: (answer) => finishMade(setup, answer.albums[0]?.album?.path),
      done: (answer) => filedWords(answer, setup.title),
      journal: (answer) => answer.journal,
    });

  const add = (row: TakeoutRow, album: AlbumTarget) =>
    decisions.decide<TakeoutAlbumFileAnswer>({
      row,
      whole: true,
      command: addCommand(row.path, album.path),
      label: `Adding “${row.title}” to “${album.title}”`,
      failed: `Couldn't add it to “${album.title}”`,
      done: (answer) => filedWords(answer, album.title),
      journal: (answer) => answer.journal,
    });

  const createAll = (all: TakeoutRow[], access: NewAccess) => {
    const made: AlbumTarget[] = [];
    decisions.run({
      verb: 'Making',
      noun: ALBUMS,
      label: `Making ${albumWord(all.length)} from Google Photos`,
      chunks: createChunks(all, access.changed ? access.ownerOnly ? 'private' : 'unshared' : undefined),
      answered: (answer) => made.push(...(answer as TakeoutAlbumFileAnswer).albums.flatMap(({ album }) => album ? [{ path: album.path, title: album.title }] : [])),
      ...(access.changed ? { last: () => giveAccess(made, access) } : {}),
      total: { groups: all.length, files: all.reduce((sum, row) => sum + row.photos, 0) },
      done: ({ groups }) => `${albumWord(groups)} made`,
    });
    setSelected(new Set());
  };

  /** Ignore albums, or bring them back: they change lists at once, and are where they were again when it fails. */
  const ignore = async (all: TakeoutRow[], off = false) => {
    const names = all.map((row) => row.name);
    const [from, to] = off ? [ignored, list] : [list, ignored];
    from.leave(names);
    setSelected((before) => new Set([...before].filter((name) => !names.includes(name))));
    try {
      for (const command of ignoreCommands(names, off)) await execCommand(command);
      if (!off) {
        notify({
          message: `${all.length === 1 ? `“${all[0].title}”` : albumWord(all.length)} ignored`,
          action: { label: 'Undo', onClick: () => void ignore(all, true) },
        });
      }
      if (off || ignoredShown) to.back(names);
    } catch (error) {
      notify({ message: `Couldn't ${off ? 'bring back' : 'ignore'} ${all.length === 1 ? `“${all[0].title}”` : albumWord(all.length)}: ${messageOf(error)}`, color: 'red' });
      from.back(names);
    }
    onChanged();
  };

  const select = (name: string) =>
    setSelected((before) => {
      const next = new Set(before);
      if (!next.delete(name)) next.add(name);
      return next;
    });

  const failureOf = (name: string) => {
    const failure = failures.get(name);
    return failure && { message: failure.message, retry: () => failure.again(decisions.decide) };
  };

  return (
    <Stack gap='sm' px='md'>
      {list.error && rows.length === 0
        ? <Alert color='red'>{list.error}</Alert>
        : list.rows === null
        ? <PageLoader label='Reading the albums…' />
        : rows.length === 0 && !list.more
        ? backlog === 0 && <EmptyState title='No Google albums left'>What became of each is on the Done tab.</EmptyState>
        : (
          <>
            <Group justify='space-between' gap='xs' mih={30}>
              <Checkbox
                size='xs'
                checked={rows.length > 0 && picked.length === rows.length}
                indeterminate={picked.length > 0 && picked.length < rows.length}
                onChange={() => setSelected(picked.length === rows.length ? new Set() : new Set(rows.map((row) => row.name)))}
                label={picked.length > 0 ? `${albumWord(picked.length)} selected` : 'The albums you had in Google Photos'}
                styles={{ input: { cursor: 'pointer' }, label: { cursor: 'pointer' } }}
              />
              <Group gap='xs'>
                {backlog > 0 && <Text size='xs' c='dimmed'>◌ {backlog.toLocaleString()} applying</Text>}
                {picked.length > 0 && (
                  <>
                    <Button size='xs' leftSection={<TablerIcon name='photo-plus' size={14} />} disabled={makeable.length === 0} onClick={() => setSeveral(makeable)}>
                      Create {albumWord(makeable.length)}…
                    </Button>
                    <Button size='xs' variant='default' onClick={() => void ignore(picked)}>Ignore {albumWord(picked.length)}</Button>
                  </>
                )}
              </Group>
            </Group>
            {rows.map((row) => (
              <TakeoutAlbumRow
                key={row.name}
                row={row}
                selected={selected.has(row.name)}
                onSelect={() => select(row.name)}
                onCreate={() => setCreating({ row, start: { name: row.title, description: row.description, media: daysOf([row.days?.from, row.days?.to]) } })}
                onAdd={() => setAdding(row)}
                onIgnore={() => void ignore([row])}
                failure={failureOf(row.name)}
              />
            ))}
            {list.error && <Alert color='red'>{list.error}</Alert>}
            <Box ref={sentinelRef} h={1} />
            {list.loading && list.more && <PageLoader label='Reading more albums…' />}
          </>
        )}

      {(ignoredCount > 0 || (ignored.rows?.length ?? 0) > 0) && (
        <Box>
          <Button
            size='compact-sm'
            variant='subtle'
            color='gray'
            aria-expanded={ignoredShown}
            rightSection={<TablerIcon name={ignoredShown ? 'chevron-up' : 'chevron-down'} size={14} />}
            onClick={() => setIgnoredShown(!ignoredShown)}
          >
            {ignoredCount.toLocaleString()} ignored
          </Button>
          {ignoredShown && (
            <Stack gap={4} mt='xs' px='sm'>
              {ignored.error && <Alert color='red'>{ignored.error}</Alert>}
              {ignored.rows?.map((row) => (
                <Group key={row.name} justify='space-between' wrap='nowrap' gap='sm' py={4}>
                  <Text size='sm' truncate style={{ minWidth: 0 }}>
                    {row.title} <Text span size='xs' c='dimmed'>{whereabouts(row)}</Text>
                  </Text>
                  <Button size='compact-xs' variant='subtle' onClick={() => void ignore([row], true)}>Bring back</Button>
                </Group>
              ))}
              {ignored.more && (
                <Group justify='center'>
                  <Button size='compact-xs' variant='subtle' loading={ignored.loading} onClick={ignored.loadMore}>Show more</Button>
                </Group>
              )}
            </Stack>
          )}
        </Box>
      )}

      <CreateAlbumDialog
        group={creating && creating.start}
        subtitle={creating ? whereabouts(creating.row) : undefined}
        hint={creating ? filingHint(creating.row) : undefined}
        onClose={() => setCreating(null)}
        onConfirm={(setup) => {
          setCreating(null);
          if (creating) create(creating.row, setup);
        }}
      />
      <CreateAlbumsDialog
        rows={several}
        onClose={() => setSeveral(null)}
        onConfirm={(all, access) => {
          setSeveral(null);
          createAll(all, access);
        }}
      />
      <Dialog
        opened={adding !== null}
        onClose={() => setAdding(null)}
        title={adding ? `Add “${adding.title}” to an existing album` : 'Add to an existing album'}
        subtitle={adding ? whereabouts(adding) : undefined}
        icon='library-plus'
        pattern='album'
        size='lg'
      >
        <AlbumFinder
          key={adding?.name}
          opened={adding !== null}
          suggested={new Set(adding?.in ? [adding.in.path] : [])}
          timeStart={adding?.days?.from}
          timeEnd={adding?.days?.to}
          action='Add here'
          onMove={(album) => {
            setAdding(null);
            if (adding) add(adding, album);
          }}
        >
          {adding?.in
            ? (
              <AlbumOffer
                album={adding.in}
                timeStart={adding.days?.from}
                timeEnd={adding.days?.to}
                detail={albumFacts(adding.in)}
                reasons={[`It has ${adding.in.holds.toLocaleString()} of the ${adding.photos.toLocaleString()} photos already`]}
                writable={adding.in.writable}
                action='Add here'
                onMove={() => {
                  setAdding(null);
                  add(adding, { path: adding.in!.path, title: adding.in!.title });
                }}
              />
            )
            : <Text size='sm' c='dimmed' px='xs'>No album in the library has any of its photos. Find one by name above.</Text>}
        </AlbumFinder>
      </Dialog>
    </Stack>
  );
}
