import type { DuplicateSet } from '@archive/media/api';
import { Anchor, Button, Text } from '@mantine/core';
import { Link } from 'react-router-dom';
import { albumRoute } from '../../media/lib/album-path.ts';
import {
  alongsideLine,
  canKeepIn,
  type CopyRow,
  fateLine,
  type InboxRow,
  inboxTitle,
  keptFolder,
  libraryAlbums,
  libraryLine,
  type LibraryRow,
  namedLike,
  peekKeys,
  removeLabel,
  removes,
  type RowChoice,
} from '../lib/copy-rows.ts';
import type { CategoryPlace } from '../lib/folders.ts';
import { CopySheet, pictureOf } from './CopySheet.tsx';
import { DecisionRow } from './DecisionRow.tsx';
import { FolderPath } from './FolderPath.tsx';
import { Places } from './Places.tsx';

type Props = {
  category: CategoryPlace;
  row: CopyRow;
  /** Which folder its photos are kept in, and those left out. */
  choice: RowChoice;
  onChoose: (choice: RowChoice) => void;
  /** The photos that stand for it while it is closed, by key, once they are read. */
  photos: ReadonlyMap<string, DuplicateSet>;
  current: boolean;
  opened: boolean;
  onToggle: () => void;
  onRemove: () => void;
};

/**
 * One row of the Duplicates tab: a staging folder with files the library has, and the albums they
 * are in; or photos that lie in the same folders of the import, with the folder to keep them in to
 * choose. Its button says how many files go, and from where; opened, it shows every photo, to leave some out.
 */
export function CopiesRow({ category, row, choice, onChoose, photos, current, opened, onToggle, onRemove }: Props) {
  const leaveOut = (set: DuplicateSet) => {
    const out = new Map(choice.out);
    if (!out.delete(set.key)) out.set(set.key, set);
    onChoose({ ...choice, out });
  };
  return (
    <DecisionRow
      id={row.id}
      current={current}
      pictures={peekKeys(row).map((key) => photos.get(key)).map((set) => set && pictureOf(set))}
      opened={opened}
      onToggle={onToggle}
      actions={<Button size='xs' variant='default' disabled={removes(row, choice) === 0} onClick={onRemove}>{removeLabel(category, row, choice)}</Button>}
      sheet={() => <CopySheet scope={category.path} row={row} out={choice.out} onToggle={leaveOut} />}
    >
      {row.place === 'library' ? <LibraryFacts category={category} row={row} /> : <ImportFacts category={category} row={row} choice={choice} onChoose={onChoose} />}
    </DecisionRow>
  );
}

/** A staging folder, how much of it the library has, and in which albums. */
function LibraryFacts({ category, row }: { category: CategoryPlace; row: LibraryRow }) {
  const { named, rest } = libraryAlbums(row);
  return (
    <>
      <Text size='sm' mb={4}>
        <FolderPath category={category} path={row.folder.path} copies />
      </Text>
      <Text size='sm' c='dimmed'>
        {libraryLine(row)}
        {named.map((album, at) => (
          <span key={album.path}>
            {at === 0 ? ': ' : ', '}
            <Anchor component={Link} to={albumRoute(album.path)} inherit c='bright' underline='hover' title='Open the album'>{album.name}</Anchor>
            {named.length > 1 || rest ? ` (${album.files.toLocaleString()})` : ''}
          </span>
        ))}
        {rest && `, ${rest}`}
      </Text>
    </>
  );
}

/** Photos that lie more than once in the import: in which folders, and what becomes of them in each. */
function ImportFacts({ category, row, choice, onChoose }: { category: CategoryPlace; row: InboxRow; choice: RowChoice; onChoose: (choice: RowChoice) => void }) {
  const { folders } = row.set;
  return (
    <>
      <Text size='sm' fw={600} mb={4}>{inboxTitle(row)}</Text>
      {folders.length === 1
        ? (
          <>
            <Text size='sm'>
              <FolderPath category={category} path={folders[0].path} copies />
            </Text>
            <Text size='sm' c='dimmed'>{alongsideLine(row)}</Text>
          </>
        )
        : (
          <Places
            label='Keep them in'
            chosen={keptFolder(row, choice).path}
            onChoose={(path) => onChoose({ ...choice, keepIn: path })}
            places={folders.map((folder) => ({
              id: folder.path,
              where: <FolderPath category={category} path={folder.path} copies />,
              named: namedLike(row, folder),
              fate: fateLine(row, folder, choice),
              blocked: !canKeepIn(row, folder),
            }))}
          />
        )}
    </>
  );
}
