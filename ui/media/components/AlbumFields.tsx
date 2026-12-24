import { CoverAvatar, MarkdownEditor, TablerIcon } from '@ein/ui/components';
import { useEntityComplete } from '@ein/ui/hooks';
import { Group, Loader, Select, Stack, Text, TextInput } from '@mantine/core';
import { DateInput } from '@mantine/dates';
import { useState } from 'react';
import { LabelsField, type LabelsFieldProps } from '../../components/NodeLabels.tsx';
import type { AlbumDetails, MediaDays, SeriesNeighbour } from '../lib/album-details.ts';

/**
 * Pick the album before or after this one in a series: find one by name, or clear the field for
 * none. The album being edited is not offered.
 */
function SeriesField({ label, value, onChange, self }: { label: string; value?: SeriesNeighbour; onChange: (value?: SeriesNeighbour) => void; self?: string }) {
  const [search, setSearch] = useState('');
  // The field shows the chosen album's name in its box; only something else typed there is a search.
  const typed = search.trim() && search !== value?.title ? search : undefined;
  const { hits, loading } = useEntityComplete(typed, ['album']);
  const choices = [
    ...(value ? [value] : []),
    ...hits.filter((hit) => hit.path !== self && hit.path !== value?.path).map((hit) => ({ path: hit.path, title: hit.name })),
  ];
  return (
    <Select
      label={label}
      placeholder='None'
      searchable
      clearable
      data={choices.map((choice) => ({ value: choice.path, label: choice.title }))}
      value={value?.path ?? null}
      onChange={(path) => onChange(choices.find((choice) => choice.path === path))}
      searchValue={search}
      onSearchChange={setSearch}
      // The completion has ranked the names already.
      filter={({ options }) => options}
      nothingFoundMessage={typed ? (loading ? 'Searching…' : 'No album by that name') : "Type part of an album's name"}
      rightSection={loading ? <Loader size={14} /> : undefined}
      renderOption={({ option }) => (
        <Group gap='sm' wrap='nowrap'>
          <CoverAvatar path={option.value} size={28} radius='sm' fallback={<TablerIcon name='photo' size={14} />} />
          <Text size='sm' truncate>{option.label}</Text>
        </Group>
      )}
    />
  );
}

type Props = {
  name: string;
  onName: (name: string) => void;
  /** A line under the name. */
  nameHint?: string;
  labels: LabelsFieldProps['draft'];
  /** The rest of its details; none for an album that has only a name and labels. */
  details?: AlbumDetails;
  onDetails: (change: Partial<AlbumDetails>) => void;
  /** Its media's days, which the span keeps to or reaches out past; the span is left out until they are known. */
  media?: MediaDays;
  /** The album's own path, which is not offered as its neighbour; none for one that is not made yet. */
  self?: string;
};

/**
 * Everything a person sets about an album but who sees it: its name, description, labels, the days
 * its span starts and ends on, and its neighbours in a series. For the dialogs that make an album
 * and that edit one. The span can reach out past the media, to cover the journey there and back,
 * but not in past them: the fields stop at the first and last capture.
 */
export function AlbumFields({ name, onName, nameHint, labels, details, onDetails, media, self }: Props) {
  return (
    <Stack gap='md'>
      <TextInput
        data-autofocus
        label='Name'
        description={nameHint}
        placeholder='Summer 2020'
        value={name}
        onChange={(event) => onName(event.currentTarget.value)}
        required
      />
      {details && <MarkdownEditor label='Description' placeholder='Optional' value={details.description} onChange={(description) => onDetails({ description })} />}
      <LabelsField draft={labels} />
      {details && media && (
        <Stack gap={4}>
          <Group grow align='flex-start'>
            <DateInput
              label='Starts'
              valueFormat='YYYY-MM-DD'
              value={details.start}
              onChange={(start) => onDetails({ start })}
              maxDate={media.first ?? details.end ?? undefined}
              clearable
            />
            <DateInput
              label='Ends'
              valueFormat='YYYY-MM-DD'
              value={details.end}
              onChange={(end) => onDetails({ end })}
              minDate={media.last ?? details.start ?? undefined}
              clearable
            />
          </Group>
          <Text size='xs' c='dimmed'>
            {media.first
              ? `The media run from ${media.first} to ${media.last}. Reach out past them to cover the journey there and back.`
              : self
              ? 'Nothing in the album is dated yet; the span is what you set here.'
              : 'Left empty, the span follows the pictures in the album.'}
          </Text>
        </Stack>
      )}
      {details && (
        <Stack gap={4}>
          <Group grow align='flex-start'>
            <SeriesField label='Previous album' value={details.previous} onChange={(previous) => onDetails({ previous })} self={self} />
            <SeriesField label='Next album' value={details.next} onChange={(next) => onDetails({ next })} self={self} />
          </Group>
          <Text size='xs' c='dimmed'>Albums in a series link to each other from their headers. The album you pick links back here.</Text>
        </Stack>
      )}
    </Stack>
  );
}
