import { EmptyState, FillWindow, NodeBrowser } from '@ein/ui/components';
import type { PersonInfo } from '../hooks/usePeople.ts';

type PersonFilesTabProps = {
  person: PersonInfo;
  /** Their `files/`, which the listing stays within. */
  root: string;
  /** The folder listed: `root`, or one below it. */
  folder: string;
  onFolder: (path: string) => void;
  /** Whether the reader may put files there. */
  editable: boolean;
};

/**
 * The files kept with a person, as the Nodes page lists a folder: the window below the header, edge
 * to edge.
 */
export function PersonFilesTab({ person, root, folder, onFolder, editable }: PersonFilesTabProps) {
  if (person.files === undefined) {
    return (
      <EmptyState title={`No files kept with ${person.name} yet`}>
        {editable ? 'Drop files or folders anywhere on this page, or press Upload.' : undefined}
      </EmptyState>
    );
  }
  return (
    <FillWindow>
      <NodeBrowser path={folder} root={root} onNavigate={onFolder} />
    </FillWindow>
  );
}
