import { Anchor, Text } from '@mantine/core';
import { Link } from 'react-router-dom';
import { type CategoryPlace, folderRoute, folderTrail } from '../lib/folders.ts';

type Props = {
  /** The category whose page it stands on. */
  category: CategoryPlace;
  /** The staged folder's path. */
  path: string;
  /** It is named for the exact copies in it, which only the Nodes view of the Files tab lists. */
  copies?: boolean;
};

/** A staged folder by its whole path below the category, its own name last, which opens it on the Files tab. */
export function FolderPath({ category, path, copies }: Props) {
  const { above, name } = folderTrail(category, path);
  const route = folderRoute(path, copies);
  return (
    <Text span inherit className='mrx-folder-path'>
      {above.length > 0 && <span>{above.map((each) => `${each} / `).join('')}</span>}
      {route ? <Anchor component={Link} to={route} inherit fw={600} c='bright' underline='hover' title='Open the folder'>{name}</Anchor> : name}
    </Text>
  );
}
