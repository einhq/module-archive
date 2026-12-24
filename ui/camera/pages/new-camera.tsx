import { CAMERAS_ROOT } from '@archive/paths';
import { slugifyCameraName } from '@archive/people/slug';
import { NewAccessFields, RouteForm } from '@ein/ui/components';
import { useNewAccess, useSurface } from '@ein/ui/hooks';
import { shq } from '@ein/ui/lib';
import { execCommand } from '@ein/ui/signals';
import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useNewLabels } from '../../components/NodeLabels.tsx';
import { setUpNew } from '../../lib/set-up-new.ts';
import { CameraFields, cameraProblem } from '../components/CameraFields.tsx';
import { cameraChanges, EMPTY } from '../lib/camera-changes.ts';

/** The shell's dialog takes its frame from here; as a page, this is its heading. */
export const handle = { title: 'Register Camera', icon: 'device-camera-phone', pattern: 'camera', dialogSize: 'lg', signedIn: true };

/**
 * `/cameras/new`: register a camera — in the dialog from the top bar's Create menu or a scan
 * proposal (whose make, model and serial come along in the query), or as a page of its own: what the
 * camera's Edit dialog has, and who has access to it. With `?stay=1` the dialog closes on the page
 * it was opened over, rather than opening the camera's.
 */
export default function NewCameraPage() {
  const surface = useSurface();
  const [params] = useSearchParams();
  const [draft, setDraft] = useState(() => ({
    ...EMPTY,
    ...Object.fromEntries((['name', 'make', 'model', 'serial'] as const).map((key) => [key, params.get(key) ?? ''])),
  }));
  const labels = useNewLabels();
  const access = useNewAccess('camera', CAMERAS_ROOT, { inherits: true });

  const create = async () => {
    const problem = cameraProblem(draft);
    if (problem) throw new Error(problem);
    const name = draft.name.trim();
    const id = slugifyCameraName(name);
    if (!id) throw new Error('a name needs a letter or a digit');
    const path = `${CAMERAS_ROOT}/${id}`;
    await execCommand(`camera-create ${shq(path)} --name=${shq(name)}`);
    // In one change, so the files it took are linked and dated once, by everything said of it.
    const changes = cameraChanges({ ...EMPTY, name: draft.name }, draft);
    const commands = changes.length > 0 ? [`camera-update ${shq(path)} ${changes.join(' ')}`] : [];
    const { gone } = await setUpNew(name, path, { commands, labels: labels.value, access });
    if (gone || params.get('stay') === '1') surface.close();
    else surface.openPage(`/cameras/${id}`);
  };

  return (
    <RouteForm submit={create} disabled={!draft.name.trim()} submitLabel='Register' access={<NewAccessFields access={access} />}>
      <CameraFields draft={draft} onChange={setDraft} labels={labels} />
    </RouteForm>
  );
}
