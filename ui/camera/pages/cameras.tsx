import { Alert, Button, Text } from '@mantine/core';
import {
  BrowseHeading,
  BrowsePage,
  type BrowseView,
  CardGrid,
  EmptyState,
  HeaderChoice,
  HeaderChoices,
  HeaderStats,
  ListFilterInput,
  NameList,
  PageLoader,
  Shelf,
  TablerIcon,
} from '@ein/ui/components';
import { compareNames, countOf, initialOf, matchesText } from '@ein/ui/lib';
import { usePersistedState, useUrlParam } from '@ein/ui/hooks';
import { mayWrite, openDialog } from '@ein/ui/signals';
import { useMemo, useState } from 'react';
import { CameraCard, cameraRoute } from '../components/CameraCard.tsx';
import { UnregisteredCameras } from '../components/UnregisteredCameras.tsx';
import { type CameraListEntry, useCameras } from '../hooks/useCameras.ts';
import { byLatest, byUse, cameraShelves, cameraYears } from '../lib/camera-shelves.ts';

type Scope = 'registered' | 'unregistered';
type CameraSort = 'name' | 'name-desc' | 'model' | 'used' | 'latest';

const byName = (a: CameraListEntry, b: CameraListEntry) => compareNames(a.name, b.name);
const modelOf = (camera: CameraListEntry) => [camera.make, camera.model, camera.name].filter(Boolean).join(' ');
const compareBy: Record<CameraSort, (a: CameraListEntry, b: CameraListEntry) => number> = {
  name: byName,
  'name-desc': (a, b) => byName(b, a),
  model: (a, b) => compareNames(modelOf(a), modelOf(b)),
  used: byUse,
  latest: byLatest,
};

const keyOf = (camera: CameraListEntry) => camera.id;
const card = (camera: CameraListEntry) => <CameraCard camera={camera} />;
const line = (camera: CameraListEntry) => ({ name: camera.name, href: cameraRoute(camera), fact: cameraYears(camera), count: camera.files, cover: camera.cover });
const initial = (camera: CameraListEntry) => initialOf(camera.name);

export const handle = { fullBleed: true };

export default function CamerasPage() {
  const [search, setSearch] = useUrlParam('q');
  const [scope, setScope] = useState<Scope>('registered');
  const [sortBy, setSortBy] = usePersistedState<CameraSort>('cameras.list.sort', 'name');
  const { cameras, loading, counted, error, scan, scanning, scanError, runScan, adopt } = useCameras({ count: true });

  const shown = useMemo(
    () => cameras.filter((camera) => matchesText([camera.name, camera.model, camera.make, camera.serialNumber], search)).toSorted(compareBy[sortBy]),
    [cameras, search, sortBy],
  );

  const showUnregistered = () => {
    setScope('unregistered');
    // The scan is a question about the whole corpus, so it is asked once per
    // visit rather than on every render of this view.
    if (!scan && !scanning) void runScan();
  };

  const body = (view: BrowseView) => {
    if (scope === 'unregistered') return <UnregisteredCameras scan={scan} scanning={scanning} scanError={scanError} runScan={runScan} adopt={adopt} />;
    if (!loading && !error && cameras.length === 0) {
      return (
        <EmptyState
          title='No cameras registered yet'
          actions={
            <>
              <Button variant='light' onClick={showUnregistered}>Show unregistered</Button>
              {mayWrite.value && <Button variant='default' onClick={() => openDialog('/cameras/new')}>New camera</Button>}
            </>
          }
        >
          The cameras and phones that took the pictures. Unregistered lists the ones the archive has already seen.
        </EmptyState>
      );
    }
    if (view === 'start') return counted || error ? <CameraShelves cameras={cameras} /> : <Shelf title='Most used' items={undefined} itemKey={keyOf}>{card}</Shelf>;
    // Put in order by what they took, they wait for that rather than change places once it is in.
    if (loading || (!counted && (sortBy === 'used' || sortBy === 'latest'))) return <PageLoader />;
    if (shown.length === 0) return <Text c='dimmed' ta='center' py='xl'>No cameras found matching "{search}"</Text>;
    if (view === 'cards') return <CameraCards cameras={shown} />;
    return <NameList items={shown} itemKey={keyOf} line={line} group={sortBy === 'name' || sortBy === 'name-desc' ? initial : undefined} column={290} />;
  };

  return (
    <BrowsePage
      title='Cameras'
      pattern='camera'
      meta={<HeaderStats items={loading ? undefined : [countOf(cameras.length, 'camera', 'cameras')]} />}
      narrowed={Boolean(search)}
      startOnly={scope === 'unregistered' || (!loading && cameras.length === 0)}
      input={<ListFilterInput value={search} onChange={setSearch} what='cameras' />}
      choices={
        <HeaderChoices>
          <HeaderChoice
            label='Show'
            variant='segmented'
            value={scope}
            onChange={(next) => (next === 'unregistered' ? showUnregistered() : setScope('registered'))}
            options={[
              { label: `Registered (${cameras.length})`, value: 'registered', icon: <TablerIcon name='camera-check' size={18} /> },
              { label: scan ? `Unregistered (${scan.proposals.length})` : 'Unregistered', value: 'unregistered', icon: <TablerIcon name='camera-question' size={18} /> },
            ]}
          />
          <HeaderChoice
            label='Sort'
            value={sortBy}
            onChange={(value) => setSortBy(value as CameraSort)}
            disabled={scope === 'unregistered'}
            options={[
              { value: 'name', label: 'Name (A-Z)', icon: <TablerIcon name='sort-ascending-letters' size={18} /> },
              { value: 'name-desc', label: 'Name (Z-A)', icon: <TablerIcon name='sort-descending-letters' size={18} /> },
              { value: 'model', label: 'Make / model', icon: <TablerIcon name='camera' size={18} /> },
              { value: 'used', label: 'Most used first', icon: <TablerIcon name='sort-descending-numbers' size={18} /> },
              { value: 'latest', label: 'Latest used first', icon: <TablerIcon name='clock' size={18} /> },
            ]}
          />
        </HeaderChoices>
      }
    >
      {(view) => (
        <>
          {error && <Alert icon={<TablerIcon name='alert-circle' size={16} />} color='red' mb='lg'>{error.message}</Alert>}
          {body(view)}
        </>
      )}
    </BrowsePage>
  );
}

/** The cameras that took something, by how much and how lately and by maker; every camera where none did. */
function CameraShelves({ cameras }: { cameras: readonly CameraListEntry[] }) {
  const shelves = useMemo(() => cameraShelves(cameras, new Date().getFullYear()), [cameras]);
  if (shelves.length === 0) return <CameraCards cameras={cameras} />;
  return shelves.map(({ title, cameras, total }) => <Shelf key={title} title={title} total={total} items={cameras} itemKey={keyOf}>{card}</Shelf>);
}

/** A card for every camera with a picture to show, and by name under them the ones that took none. */
function CameraCards({ cameras }: { cameras: readonly CameraListEntry[] }) {
  const pictured = cameras.filter((camera) => camera.files !== 0 || camera.cover);
  const others = cameras.filter((camera) => camera.files === 0 && !camera.cover);
  return (
    <>
      {pictured.length > 0 && <CardGrid items={pictured} itemKey={keyOf}>{card}</CardGrid>}
      {others.length > 0 && (
        <>
          <BrowseHeading total={others.length}>No pictures yet</BrowseHeading>
          <NameList items={others} itemKey={keyOf} line={line} column={290} />
        </>
      )}
    </>
  );
}
