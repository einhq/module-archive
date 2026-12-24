import { NumberInput, Select, SimpleGrid, Stack, Switch, TextInput } from '@mantine/core';
import { parseClockOffset } from '@archive/camera/clock-offset';
import { MarkdownEditor } from '@ein/ui/components';
import { LabelsField, type LabelsFieldProps } from '../../components/NodeLabels.tsx';
import type { CameraFields as Fields } from '../lib/camera-changes.ts';

/**
 * Every IANA zone the browser knows — the same list `camera-update` validates
 * against, since both sides ask ICU.
 */
const TIMEZONES = (() => {
  try {
    return Intl.supportedValuesOf('timeZone');
  } catch {
    return [] as string[];
  }
})();

type TextField = Exclude<keyof Fields, 'digitizer' | 'quicktimeUtc'>;

/** What opens a clip of a camera's device's stream. */
const CLIP_OPTIONS = [
  { value: 'face', label: 'Around a face' },
  { value: 'motion', label: 'Around a face or motion' },
  { value: 'off', label: 'Off' },
];

/** What is wrong with a camera's settings, which the form then says; undefined when nothing is. */
export const cameraProblem = (fields: Fields): string | undefined => {
  if (!fields.name.trim()) return 'a camera needs a name';
  if (fields.clockOffset.trim() && parseClockOffset(fields.clockOffset) === undefined) {
    return 'a clock offset says how far its clock ran ahead, such as +23h 2m, or -5m when it was behind';
  }
  return undefined;
};

type CameraFieldsProps = {
  draft: Fields;
  onChange: (draft: Fields) => void;
  labels: LabelsFieldProps['draft'];
  /** Whether it is part of a device with a stream, whose clips are then set here. */
  streams?: boolean;
};

/**
 * A camera's settings, for the dialogs that register one and that edit one: its name, what matches
 * files to it, how its dates are read, its clips when it is part of a device, and its labels.
 */
export function CameraFields({ draft, onChange, labels, streams }: CameraFieldsProps) {
  const field = (key: TextField): string => draft[key] ?? '';
  const setField = (key: TextField, value: string) => onChange({ ...draft, [key]: value });

  return (
    <Stack gap='sm'>
      <TextInput data-autofocus label='Name' required value={field('name')} onChange={(event) => setField('name', event.currentTarget.value)} />
      <SimpleGrid cols={{ base: 1, sm: 2 }}>
        <TextInput
          label='Make'
          placeholder='Canon'
          description='As exif writes it — matching reads these, not the name.'
          value={field('make')}
          onChange={(event) => setField('make', event.currentTarget.value)}
        />
        <TextInput label='Model' placeholder='Canon EOS 5D Mark III' value={field('model')} onChange={(event) => setField('model', event.currentTarget.value)} />
      </SimpleGrid>
      <TextInput
        label='Serial number'
        description='Identifies one body; make and model only identify a model line.'
        value={field('serial')}
        onChange={(event) => setField('serial', event.currentTarget.value)}
      />
      <Select
        label='Timezone'
        placeholder='Not set'
        description='The zone its clock was set to.'
        data={TIMEZONES}
        value={field('timezone') || null}
        onChange={(value) => setField('timezone', value ?? '')}
        searchable
        clearable
        limit={50}
        nothingFoundMessage='No such timezone'
      />
      <SimpleGrid cols={{ base: 1, sm: 2 }}>
        <TextInput
          label='Clock is off by'
          placeholder='0'
          description='How far ahead its clock was, such as +23h 2m; -5m when behind.'
          value={field('clockOffset')}
          onChange={(event) => setField('clockOffset', event.currentTarget.value)}
        />
        <TextInput
          label='From'
          placeholder='All its pictures'
          description='The date its clock was off from: 2017, 2017-06 or 2017-06-20.'
          value={field('clockFrom')}
          onChange={(event) => setField('clockFrom', event.currentTarget.value)}
        />
      </SimpleGrid>
      <Switch
        label='Scanner or digitizer'
        description='Its EXIF camera dates say when the file was scanned, not when the photograph was taken.'
        checked={draft.digitizer ?? false}
        onChange={(event) => onChange({ ...draft, digitizer: event.currentTarget.checked })}
      />
      <Switch
        label='Video times in UTC'
        description='Its videos keep their recording time in UTC, as phones do. Turn on for a phone whose videos come out off by its time zone.'
        checked={draft.quicktimeUtc ?? false}
        onChange={(event) => onChange({ ...draft, quicktimeUtc: event.currentTarget.checked })}
      />
      {streams && (
        <SimpleGrid cols={{ base: 1, sm: 2 }}>
          <Select
            label='Clips'
            description='When a video of its stream is kept.'
            data={CLIP_OPTIONS}
            value={field('clips') || 'face'}
            onChange={(value) => setField('clips', value ?? '')}
            allowDeselect={false}
          />
          <NumberInput
            label='Keep clips (days)'
            description='0 keeps them.'
            placeholder='30'
            min={0}
            allowDecimal={false}
            allowNegative={false}
            value={field('clipDays')}
            onChange={(value) => setField('clipDays', value === '' ? '' : String(value))}
          />
        </SimpleGrid>
      )}
      <MarkdownEditor label='Description' placeholder='Optional' minRows={3} value={field('description')} onChange={(value) => setField('description', value)} />
      <LabelsField draft={labels} />
    </Stack>
  );
}
