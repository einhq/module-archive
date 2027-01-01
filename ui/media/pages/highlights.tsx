import type { HighlightEvent, HighlightsAnswer, LeftOccasion } from '@archive/media/api';
import { EmptyState, EntityDetailHeader, HeaderStats, MediaGrid, PageLoader, TablerIcon } from '@ein/ui/components';
import { useCommand } from '@ein/ui/hooks';
import { countOf, formatWhen, mediaItemFrom } from '@ein/ui/lib';
import { loadStars, mayWrite, type MediaItem, openDialog, starredPaths } from '@ein/ui/signals';
import { ActionIcon, Alert, Anchor, Box, Button, Checkbox, Group, MultiSelect, NumberInput, Select, SimpleGrid, Stack, Text, Title, Tooltip } from '@mantine/core';
import { useDebouncedCallback } from '@mantine/hooks';
import { useSignals } from '@preact/signals-react/runtime';
import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { personOptions, pickerFilter } from '../../components/EntityPicker.tsx';
import { useTimelineFacets } from '../../hooks/useTimelineFacets.ts';
import { usePeople } from '../../people/hooks/usePeople.ts';
import { albumRoute } from '../lib/album-path.ts';
import {
  bringBack,
  CHOICE_PARAMS,
  choiceFromParams,
  chooseFrom,
  type HighlightsChoice,
  highlightsCommand,
  leaveOut,
  MAX_HIGHLIGHTS,
  MONTHS,
  paramsFromChoice,
  periodName,
} from '../lib/highlights.ts';

export const handle = { fullBleed: true, signedIn: true };

const ROW_HEIGHT = 150;
/** How long the number must rest before the highlights are chosen anew. */
const COUNT_DEBOUNCE_MS = 600;
/** A heart shows before the server has it; by then it does. */
const STARRED_DEBOUNCE_MS = 1500;
const WHOLE_YEAR = 'all';

const WHY: Record<LeftOccasion['why'], string> = {
  asked: 'You left it out',
  title: 'A sad occasion, by its title',
  label: 'A sad occasion, by its label',
  pictures: 'A sad occasion, by its pictures',
  'same-day': 'On the day of a sad occasion',
};

const count = (pictures: number) => countOf(pictures, 'picture', 'pictures');

/**
 * `/highlights`: what `highlights` chooses of a period, by event, for the people and the number
 * chosen; an event can be left out or brought back, and an album made of the rest. What is chosen
 * from is in the address (`lib/highlights.ts`).
 */
export default function HighlightsPage() {
  useSignals();
  const [params, setParams] = useSearchParams();
  // By value: the lightbox puts a parameter of its own in the address.
  const asked = paramsFromChoice(choiceFromParams(params)).toString();
  const choice = useMemo(() => choiceFromParams(new URLSearchParams(asked)), [asked]);
  const change = (next: HighlightsChoice) =>
    setParams((current) => {
      // What the shell keeps in the address, an open lightbox, stays.
      const others = [...current].filter(([key]) => !CHOICE_PARAMS.includes(key));
      return new URLSearchParams([...paramsFromChoice(next), ...others]);
    }, { replace: true, preventScrollReset: true });
  const { data, loading, error, refetch } = useCommand<HighlightsAnswer>(highlightsCommand(choice));

  // Hearted pictures go in first, so a heart given or taken here chooses anew.
  const chooseAgain = useDebouncedCallback(() => void refetch(), STARRED_DEBOUNCE_MS);
  useEffect(() => {
    let stop: (() => void) | undefined;
    let gone = false;
    void loadStars().then(() => {
      if (gone) return;
      let known = starredPaths.peek();
      stop = starredPaths.subscribe((stars) => {
        if (stars === known) return;
        const same = stars.size === known.size && [...stars].every((path) => known.has(path));
        known = stars;
        if (!same) chooseAgain();
      });
    });
    return () => {
      gone = true;
      stop?.();
    };
  }, [chooseAgain]);

  const { items, offsets } = useMemo(() => {
    const byPath = new Map(data?.items.map((item) => [item.path, item]));
    const items: MediaItem[] = [];
    const offsets = new Map<HighlightEvent, number>();
    for (const event of data?.events ?? []) {
      offsets.set(event, items.length);
      items.push(...event.paths.flatMap((path) => byPath.get(path) ?? []).map(mediaItemFrom));
    }
    return { items, offsets };
  }, [data]);

  const name = periodName(choice.period);
  const makeAlbum = () => {
    const form = paramsFromChoice(choice);
    form.set('name', `Highlights ${name}`);
    openDialog(`/albums/new?${form}`);
  };
  const left = data ? data.left.otherCamera + data.left.noCamera : 0;

  return (
    <Box>
      <EntityDetailHeader
        title='Highlights'
        pattern='album'
        subtitle={<Text size='sm' c='gray.2'>A few pictures of each event worth remembering</Text>}
        meta={<HeaderStats items={data && !error ? [`${count(items.length)} of ${data.candidates}`, countOf(data.events.length, 'event', 'events')] : undefined} />}
        flowContent
        actions={mayWrite.value
          ? {
            items: [{ label: 'Make album', icon: 'library-plus', button: true, disabled: loading || error !== null || items.length === 0, onClick: makeAlbum }],
          }
          : undefined}
      />
      <Stack px='md' py='lg' gap='lg'>
        <Choices choice={choice} onChange={change} />

        {error && <Alert color='red' title='The highlights could not be chosen'>{error.message}</Alert>}
        {!data && loading && <PageLoader label={`Choosing the highlights of ${name}…`} />}
        {data && !error && (
          <Stack gap='lg' aria-busy={loading} style={{ opacity: loading ? 0.5 : 1, transition: 'opacity 150ms' }}>
            {!data.looked && (
              <Alert color='yellow' icon={<TablerIcon name='alert-triangle' size={16} />}>
                The media service did not answer, so these were chosen without looking at what the pictures show.
              </Alert>
            )}
            {data.events.length === 0 && (
              <EmptyState title={data.candidates > 0 ? `No highlights of ${name}` : `Nothing to choose from in ${name}`}>
                {data.leftOccasions.length > 0
                  ? 'The events of it are left out, and listed below.'
                  : data.candidates > 0
                  ? 'None of its pictures show enough to be one.'
                  : left > 0
                  ? 'Only pictures from cameras the people chosen owned at the time count. Who owned a camera is on the camera’s page.'
                  : 'No pictures or short videos are dated to it.'}
              </EmptyState>
            )}
            <SimpleGrid cols={{ base: 1, md: 2 }} spacing='lg' verticalSpacing='lg'>
              {data.events.map((event) => {
                const offset = offsets.get(event)!;
                return (
                  <Box key={event.path} miw={0}>
                    <Group justify='space-between' wrap='nowrap' gap='xs' mb={4}>
                      <Box miw={0}>
                        <Text fw={600} truncate>
                          {event.album ? <Anchor component={Link} to={albumRoute(event.album)} inherit c='inherit'>{event.title}</Anchor> : event.title}
                        </Text>
                        <Text size='xs' c='dimmed'>
                          {/* The title of an event that is no album says when. */}
                          {event.album && `${formatWhen(event.from, event.to)} · `}
                          {event.paths.length} of {event.of}
                        </Text>
                      </Box>
                      <Tooltip label='Leave out'>
                        <ActionIcon
                          variant='subtle'
                          color='gray'
                          disabled={loading}
                          aria-label={`Leave out ${event.title}`}
                          onClick={() => change(leaveOut(choice, event.path))}
                        >
                          <TablerIcon name='x' size={18} />
                        </ActionIcon>
                      </Tooltip>
                    </Group>
                    <MediaGrid items={items.slice(offset, offset + event.paths.length)} indexOffset={offset} lightboxItems={items} targetRowHeight={ROW_HEIGHT} />
                  </Box>
                );
              })}
            </SimpleGrid>
            {left > 0 && (
              <Text size='sm' c='dimmed'>
                Not chosen from: {count(data.left.otherCamera)} by other cameras and {data.left.noCamera} with no known camera.
              </Text>
            )}
            {data.leftOccasions.length > 0 && (
              <Box>
                <Title order={3} size='h4' mb='xs'>Left out</Title>
                <Stack gap='xs'>
                  {data.leftOccasions.map((event) => (
                    <Group key={event.path} justify='space-between' wrap='nowrap'>
                      <Box miw={0}>
                        <Text truncate>{event.title}</Text>
                        <Text size='xs' c='dimmed'>{formatWhen(event.from, event.to)} · {count(event.count)} · {WHY[event.why]}</Text>
                      </Box>
                      <Button
                        variant='light'
                        size='xs'
                        style={{ flexShrink: 0 }}
                        disabled={loading}
                        aria-label={`Bring back ${event.title}`}
                        onClick={() => change(bringBack(choice, event))}
                      >
                        Bring back
                      </Button>
                    </Group>
                  ))}
                </Stack>
              </Box>
            )}
          </Stack>
        )}
      </Stack>
    </Box>
  );
}

/** What the highlights are chosen from: the period, the people, the number, and whether staging counts. */
function Choices({ choice, onChange }: { choice: HighlightsChoice; onChange: (choice: HighlightsChoice) => void }) {
  const { people } = usePeople();
  const { facets } = useTimelineFacets(['album', 'auto-album'], undefined);
  const [year, month = WHOLE_YEAR] = choice.period.split('-');
  const thisYear = new Date().getFullYear();
  const latest = Math.max(thisYear, Number(year));
  const earliest = Math.min(facets?.range?.min ?? thisYear, Number(year), thisYear - 1);
  const years = Array.from({ length: latest - earliest + 1 }, (_, back) => String(latest - back));
  const options = useMemo(() => personOptions(people), [people]);

  // What was left out is of the period it was left out of.
  const setPeriod = (period: string) => onChange({ ...choice, period, exclude: [], include: [] });
  const [typed, setTyped] = useState<string | number>(choice.count ?? '');
  const setCount = useDebouncedCallback((value: string | number) => onChange({ ...choice, count: Number(value) || undefined }), COUNT_DEBOUNCE_MS);

  return (
    <Group align='flex-end' gap='sm'>
      <Select
        label='Year'
        w={110}
        searchable
        allowDeselect={false}
        data={years}
        value={year}
        onChange={(next) => next && setPeriod(month === WHOLE_YEAR ? next : `${next}-${month}`)}
      />
      <Select
        label='Month'
        w={150}
        allowDeselect={false}
        data={[{ value: WHOLE_YEAR, label: 'Whole year' }, ...MONTHS]}
        value={month}
        onChange={(next) => next && setPeriod(next === WHOLE_YEAR ? year : `${year}-${next}`)}
      />
      <MultiSelect
        label='Taken with the cameras of'
        placeholder={choice.owners.length > 0 ? undefined : 'Everyone'}
        searchable
        clearable
        filter={pickerFilter}
        limit={50}
        nothingFoundMessage='Nobody by that name'
        data={options}
        value={choice.owners}
        onChange={(owners) => onChange(chooseFrom(choice, { owners }))}
        style={{ flex: '1 1 260px', maxWidth: 520 }}
      />
      <NumberInput
        label='At most'
        w={110}
        min={1}
        max={MAX_HIGHLIGHTS}
        allowDecimal={false}
        clampBehavior='strict'
        placeholder={month === WHOLE_YEAR ? '90' : '30'}
        value={typed}
        onChange={(value) => {
          setTyped(value);
          setCount(value);
        }}
      />
      <Checkbox label='From my staging too' checked={choice.staging} mb={8} onChange={(event) => onChange(chooseFrom(choice, { staging: event.currentTarget.checked }))} />
    </Group>
  );
}
