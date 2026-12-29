import type { DuplicateMember } from '@archive/media/api';
import { parentPath } from '@ein/ui/lib';
import { Anchor, Text } from '@mantine/core';
import { Fragment, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { albumRoute } from '../../media/lib/album-path.ts';
import type { CategoryPlace } from '../lib/folders.ts';
import { versionFacts } from '../lib/versions.ts';
import { FolderPath } from './FolderPath.tsx';

type Props = {
  category: CategoryPlace;
  /** The versions compared, a column each. */
  members: readonly DuplicateMember[];
  goes: ReadonlySet<string>;
  /** What heads a version's column: its picture, or whether it stays. */
  head: (member: DuplicateMember) => ReactNode;
  /** Keep this one of those that go instead; absent where that cannot be chosen. */
  onKeep?: (id: string) => void;
};

/**
 * How a photo's versions differ, side by side: where each lies, then only what is not the same in
 * all of them, the better value marked, and what is the same in one line below.
 */
export function VersionFacts({ category, members, goes, head, onKeep }: Props) {
  const { differ, same } = versionFacts(members, goes);
  return (
    <div>
      <dl className='mrx-facts' style={{ margin: 0, gridTemplateColumns: `62px repeat(${members.length}, minmax(0, 1fr))` }}>
        <span />
        {members.map((member) => <Fragment key={member.id}>{head(member)}</Fragment>)}
        <dt>Where</dt>
        {members.map((member) => (
          <dd key={member.id}>
            <Where category={category} member={member} />
          </dd>
        ))}
        {differ.map(({ label, cells }) => (
          <Fragment key={label}>
            <dt>{label}</dt>
            {cells.map(({ text, mark }, at) => <dd key={members[at].id} data-mark={mark}>{label === 'Name' ? breakable(text) : text}</dd>)}
          </Fragment>
        ))}
        {onKeep && (
          <>
            <span />
            {members.map((member) => (
              <span key={member.id}>
                {goes.has(member.id) && member.place === 'inbox' && <Anchor component='button' type='button' inherit onClick={() => onKeep(member.id)}>Keep this one</Anchor>}
              </span>
            ))}
          </>
        )}
      </dl>
      {same && <Text size='xs' c='dimmed' mt={6}>{same}</Text>}
    </div>
  );
}

/** Where a version lies: the album a library photo is in, or its folder in staging, each a link. */
function Where({ category, member }: { category: CategoryPlace; member: DuplicateMember }) {
  if (member.place === 'inbox') return <FolderPath category={category} path={parentPath(member.path)} />;
  if (!member.album) return <span title={member.path}>The library, in no album</span>;
  return (
    <>
      <Anchor component={Link} to={albumRoute(member.album.path)} inherit fw={600} c='bright' underline='hover' title='Open the album'>{member.album.name}</Anchor>, in the
      library
    </>
  );
}

/** A file name that may break after a `-` or `_` and before its extension, rather than within a number. */
const breakable = (name: string): ReactNode => name.split(/(?<=[_-])|(?=\.[^.]+$)/).map((part, at) => <Fragment key={at}>{at > 0 && <wbr />}{part}</Fragment>);
