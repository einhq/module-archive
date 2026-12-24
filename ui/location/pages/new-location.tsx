import { LOCATIONS_ROOT } from '@archive/paths';
import { slugifyName } from '@archive/people/slug';
import { NewAccessFields, type PositionShape, RouteForm } from '@ein/ui/components';
import { useNewAccess, useSurface } from '@ein/ui/hooks';
import { shq } from '@ein/ui/lib';
import { execCommand } from '@ein/ui/signals';
import { useState } from 'react';
import { useNewLabels } from '../../components/NodeLabels.tsx';
import { setUpNew } from '../../lib/set-up-new.ts';
import { fieldsOf, LocationFields, shapeProblem, TEXT_FIELDS } from '../components/LocationFields.tsx';
import { shapeCommands } from '../lib/shape-commands.ts';

/** The shell's dialog takes its frame from here (wide, the map beside the fields); as a page, this is its heading. */
export const handle = { title: 'Create Location', icon: 'map-pin', pattern: 'location', dialogSize: 'xl', signedIn: true };

/**
 * `/locations/new`, in the dialog from the top bar's Create menu or as a page of its own: what the
 * location's Edit dialog has, and who has access to it.
 */
export default function NewLocationPage() {
  const surface = useSurface();
  const [fields, setFields] = useState(() => fieldsOf({}));
  const [shape, setShape] = useState<PositionShape | null>(null);
  const labels = useNewLabels();
  const access = useNewAccess('location', LOCATIONS_ROOT, { inherits: true });

  const create = async () => {
    const problem = shapeProblem(shape);
    if (problem) throw new Error(problem);
    const name = fields.name.trim();
    const id = slugifyName(name);
    if (!id) throw new Error('a name needs a letter or a digit');
    const path = `${LOCATIONS_ROOT}/${id}`;
    const attrs = TEXT_FIELDS.filter((field) => fields[field].trim()).map((field) => ` --as ${shq(`${field}=${fields[field].trim()}`)}`).join('');
    // The shape is the location's `position` child, not attrs. Without one the address is what
    // location-upkeep places it from, so the two are made in one line.
    await execCommand([`mknode -t location ${shq(path)}${attrs}`, ...(shape ? shapeCommands(path, shape) : [])].join(' && '));
    const { gone } = await setUpNew(name, path, { commands: [], labels: labels.value, access });
    if (gone) surface.close();
    else surface.openPage(`/locations/${id}`);
  };

  return (
    <RouteForm submit={create} disabled={!fields.name.trim()} access={<NewAccessFields access={access} />}>
      <LocationFields
        fields={fields}
        onFields={setFields}
        shape={shape}
        onShape={setShape}
        labels={labels}
        addressHint='As it was written down. It is looked up on the map when no place is marked there.'
      />
    </RouteForm>
  );
}
