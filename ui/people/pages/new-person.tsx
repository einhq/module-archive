import { PEOPLE_ROOT } from '@archive/paths';
import { slugifyName } from '@archive/people/slug';
import { NewAccessFields, RouteForm } from '@ein/ui/components';
import { useNewAccess, useSurface } from '@ein/ui/hooks';
import { shq } from '@ein/ui/lib';
import { execCommand } from '@ein/ui/signals';
import { useState } from 'react';
import { useNewLabels } from '../../components/NodeLabels.tsx';
import { setUpNew } from '../../lib/set-up-new.ts';
import { PersonFields } from '../components/PersonFields.tsx';
import { draftFor, personUpdateCommand } from '../lib/person-draft.ts';

/** The shell's dialog takes its frame from here; as a page, this is its heading. */
export const handle = { title: 'Create Person', icon: 'user', pattern: 'person', dialogSize: 'lg', signedIn: true };

/**
 * `/people/new`, in the dialog from the top bar's Create menu or as a page of its own: what the
 * person's Edit dialog has, and who has access to them.
 */
export default function NewPersonPage() {
  const surface = useSurface();
  const [draft, setDraft] = useState(() => draftFor({}));
  const labels = useNewLabels();
  const access = useNewAccess('person', PEOPLE_ROOT, { inherits: true });

  const create = async () => {
    const name = draft.name.trim();
    const id = slugifyName(name);
    if (!id) throw new Error('a name needs a letter or a digit');
    const path = `${PEOPLE_ROOT}/${id}`;
    const facts = personUpdateCommand(path, draft);
    await execCommand(`person-create ${shq(path)} --name=${shq(name)}`);
    const { gone } = await setUpNew(name, path, { commands: [facts], labels: labels.value, access });
    if (gone) surface.close();
    else surface.openPage(`/people/${id}`);
  };

  return (
    <RouteForm submit={create} disabled={!draft.name.trim()} access={<NewAccessFields access={access} />}>
      <PersonFields draft={draft} onChange={setDraft} labels={labels} />
    </RouteForm>
  );
}
