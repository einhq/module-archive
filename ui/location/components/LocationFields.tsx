import { MapMarkers, MapShapeEditor, MapView, MarkdownEditor, type PositionShape } from '@ein/ui/components';
import { Box, Card, Group, SegmentedControl, SimpleGrid, Stack, Text, Textarea, TextInput } from '@mantine/core';
import { useMemo, useState } from 'react';
import { LabelsField, type LabelsFieldProps } from '../../components/NodeLabels.tsx';
import type { LocationDetail } from '../hooks/useLocationDetail.ts';
import { candidateBounds, candidateMarkers } from './candidates.ts';

/** What is written about a location in words. */
export const TEXT_FIELDS = ['name', 'address', 'city', 'country', 'description'] as const;
type TextField = typeof TEXT_FIELDS[number];
export type Fields = Record<TextField, string>;

/** What `location` says now; a new one's form starts empty. */
export const fieldsOf = (location: Partial<LocationDetail>): Fields => ({
  name: location.name ?? '',
  address: location.address ?? '',
  city: location.city ?? '',
  country: location.country ?? '',
  description: location.description ?? '',
});

/** Whether a shape is whole: a polygon needs three corners. */
export const shapeProblem = (shape: PositionShape | null): string | undefined =>
  shape?.polygon && shape.polygon.length < 3 ? 'a polygon needs at least three corners' : undefined;

type LocationFieldsProps = {
  fields: Fields;
  onFields: (fields: Fields) => void;
  shape: PositionShape | null;
  onShape: (shape: PositionShape | null) => void;
  /** Where it is as stored, which the map opens on. */
  saved?: PositionShape | null;
  /** The geocoder's suggestions, shown on the map for reference: accepting one is a click on the Info tab. */
  candidates?: LocationDetail['candidates'];
  labels: LabelsFieldProps['draft'];
  /** What becomes of the address, under its field. */
  addressHint: string;
};

const NO_CANDIDATES: LocationDetail['candidates'] = [];

/**
 * Everything written about a location, for the dialogs that make one and that edit one: what it is
 * called and where it is by address, and where it is on the map. Mounted anew as its dialog opens.
 */
export function LocationFields({ fields, onFields, shape, onShape, saved = null, candidates = NO_CANDIDATES, labels, addressHint }: LocationFieldsProps) {
  const [mode, setMode] = useState<'circle' | 'polygon'>(saved?.polygon ? 'polygon' : 'circle');
  const markers = useMemo(() => candidateMarkers(candidates), [candidates]);
  const bounds = useMemo(() => candidateBounds(candidates), [candidates]);
  const setField = (field: TextField, value: string) => onFields({ ...fields, [field]: value });

  const changeMode = (next: string) => {
    setMode(next as 'circle' | 'polygon');
    onShape(null); // switching shape kind starts over
  };

  return (
    <SimpleGrid cols={{ base: 1, md: 2 }} spacing='lg'>
      <Stack gap='sm'>
        <TextInput data-autofocus label='Name' required value={fields.name} onChange={(event) => setField('name', event.currentTarget.value)} />
        <Textarea
          label='Address'
          description={addressHint}
          autosize
          minRows={2}
          value={fields.address}
          onChange={(event) => setField('address', event.currentTarget.value)}
        />
        <SimpleGrid cols={2}>
          <TextInput label='City' value={fields.city} onChange={(event) => setField('city', event.currentTarget.value)} />
          <TextInput label='Country' value={fields.country} onChange={(event) => setField('country', event.currentTarget.value)} />
        </SimpleGrid>
        <MarkdownEditor label='Description' placeholder='Optional' minRows={3} value={fields.description} onChange={(value) => setField('description', value)} />
        <LabelsField draft={labels} />
      </Stack>
      <Stack gap='xs'>
        <Group justify='space-between' wrap='wrap'>
          <Text fw={500} size='sm'>On the map</Text>
          <SegmentedControl
            size='xs'
            value={mode}
            onChange={changeMode}
            data={[
              { label: 'Circle', value: 'circle' },
              { label: 'Polygon', value: 'polygon' },
            ]}
          />
        </Group>
        <Card withBorder radius='md' p={0} style={{ overflow: 'hidden' }}>
          <Box h={380}>
            <MapView
              // Deliberately not the draft: a polygon's lat/lng is its centroid, so
              // feeding it back as the camera would move the map — and reapply this
              // zoom — on every vertex added or dragged.
              center={saved ?? undefined}
              zoom={saved ? 15 : undefined}
              bounds={bounds}
            >
              {markers.length > 0 && <MapMarkers markers={markers} />}
              <MapShapeEditor mode={mode} value={shape} onChange={onShape} />
            </MapView>
          </Box>
        </Card>
        <Text c='dimmed' size='xs'>
          {mode === 'circle'
            ? 'Click to place the center; drag the pin to move and the round handle to resize.'
            : 'Click to add vertices; drag to move, click a midpoint to insert, right-click a vertex to remove.'}
          {markers.length > 0 ? ' The numbered pins are the geocoder’s suggestions, shown for reference.' : ''}
        </Text>
      </Stack>
    </SimpleGrid>
  );
}
