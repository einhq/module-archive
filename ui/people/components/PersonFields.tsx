import { MarkdownEditor, TablerIcon } from '@ein/ui/components';
import { Button, Group, Select, SimpleGrid, Stack, Text, TextInput } from '@mantine/core';
import { LabelsField, type LabelsFieldProps } from '../../components/NodeLabels.tsx';
import type { PersonContact, PersonDetail } from '../hooks/usePeople.ts';
import type { ProfileDraft } from '../lib/person-draft.ts';
import { QualifiedDateInput } from './QualifiedDateInput.tsx';

const GENDERS = [
  { value: 'female', label: 'Female' },
  { value: 'male', label: 'Male' },
  { value: 'other', label: 'Other' },
  { value: 'unknown', label: 'Unknown' },
];

type PersonFieldsProps = {
  draft: ProfileDraft;
  onChange: (draft: ProfileDraft) => void;
  labels: LabelsFieldProps['draft'];
  /** A line over the fields. */
  hint?: string;
};

/** What is recorded about a person themselves, for the dialogs that make one and that edit one. */
export function PersonFields({ draft, onChange, labels, hint }: PersonFieldsProps) {
  const set = <K extends keyof ProfileDraft>(key: K, value: ProfileDraft[K]) => onChange({ ...draft, [key]: value });

  const setContact = (index: number, key: keyof PersonContact, value: string) => {
    onChange({
      ...draft,
      contacts: draft.contacts.map((contact, contactIndex) => contactIndex === index ? { ...contact, [key]: value } : contact),
    });
  };

  const setDetail = (index: number, key: keyof PersonDetail, value: string) => {
    onChange({
      ...draft,
      details: draft.details.map((detail, detailIndex) => detailIndex === index ? { ...detail, [key]: value } : detail),
    });
  };

  return (
    <Stack gap='lg'>
      {hint && <Text c='dimmed' size='sm'>{hint}</Text>}
      <SimpleGrid cols={{ base: 1, sm: 2 }}>
        <TextInput data-autofocus required label='Name' value={draft.name} onChange={(event) => set('name', event.currentTarget.value)} />
        <TextInput label='Full name' value={draft.fullname} onChange={(event) => set('fullname', event.currentTarget.value)} />
        <TextInput label='Birth name' value={draft.birthname} onChange={(event) => set('birthname', event.currentTarget.value)} />
        <Select label='Gender' data={GENDERS} value={draft.gender} onChange={(value) => set('gender', value)} clearable />
        <QualifiedDateInput
          label='Born'
          date={draft.born}
          qualifier={draft.bornQualifier}
          onChange={(date, qualifier) => onChange({ ...draft, born: date, bornQualifier: qualifier })}
        />
        <QualifiedDateInput
          label='Died'
          date={draft.died}
          qualifier={draft.diedQualifier}
          onChange={(date, qualifier) => onChange({ ...draft, died: date, diedQualifier: qualifier })}
        />
      </SimpleGrid>
      <Stack gap='xs'>
        <Group justify='space-between'>
          <Text fw={500} size='sm'>Contact information</Text>
          <Button
            size='compact-xs'
            variant='light'
            leftSection={<TablerIcon name='plus' size={14} />}
            onClick={() => set('contacts', [...draft.contacts, { type: '', data: '' }])}
          >
            Add contact
          </Button>
        </Group>
        {draft.contacts.map((contact, index) => (
          <Group key={index} align='end' wrap='nowrap'>
            <TextInput
              label={index === 0 ? 'Type' : undefined}
              placeholder='Email, phone, address…'
              value={contact.type}
              onChange={(event) => setContact(index, 'type', event.currentTarget.value)}
              style={{ flex: 1 }}
            />
            <TextInput
              label={index === 0 ? 'Details' : undefined}
              value={contact.data}
              onChange={(event) => setContact(index, 'data', event.currentTarget.value)}
              style={{ flex: 2 }}
            />
            <Button
              variant='subtle'
              color='red'
              px={8}
              aria-label='Remove contact'
              onClick={() => set('contacts', draft.contacts.filter((_, contactIndex) => contactIndex !== index))}
            >
              <TablerIcon name='trash' size={16} />
            </Button>
          </Group>
        ))}
        {draft.contacts.length === 0 && <Text c='dimmed' size='sm'>No contact information recorded.</Text>}
      </Stack>
      <Stack gap='xs'>
        <Group justify='space-between'>
          <Text fw={500} size='sm'>Details</Text>
          <Button
            size='compact-xs'
            variant='light'
            leftSection={<TablerIcon name='plus' size={14} />}
            onClick={() => set('details', [...draft.details, { key: '', value: '' }])}
          >
            Add detail
          </Button>
        </Group>
        {draft.details.map((detail, index) => (
          <Group key={index} align='end' wrap='nowrap'>
            <TextInput
              label={index === 0 ? 'Name' : undefined}
              placeholder='Occupation, title, religion…'
              value={detail.key}
              onChange={(event) => setDetail(index, 'key', event.currentTarget.value)}
              style={{ flex: 1 }}
            />
            <TextInput
              label={index === 0 ? 'Value' : undefined}
              value={detail.value}
              onChange={(event) => setDetail(index, 'value', event.currentTarget.value)}
              style={{ flex: 2 }}
            />
            <Button
              variant='subtle'
              color='red'
              px={8}
              aria-label='Remove detail'
              onClick={() => set('details', draft.details.filter((_, detailIndex) => detailIndex !== index))}
            >
              <TablerIcon name='trash' size={16} />
            </Button>
          </Group>
        ))}
        {draft.details.length === 0 && <Text c='dimmed' size='sm'>No details recorded.</Text>}
      </Stack>
      <TextInput label='Allergies' value={draft.allergies} onChange={(event) => set('allergies', event.currentTarget.value)} />
      <MarkdownEditor label='Description' placeholder='Optional' value={draft.description} onChange={(value) => set('description', value)} />
      <LabelsField draft={labels} />
    </Stack>
  );
}
