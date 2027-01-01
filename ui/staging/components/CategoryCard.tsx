import type { StagingCategoryInfo, StagingFileCounts } from '@archive/staging/api';
import { type BarSegment, CANCELLED_COLOR, StackedBar, TablerIcon, WAITING_COLOR, WORKLOAD_COLORS } from '@ein/ui/components';
import { countOf, formatBytes, uploadsUnder } from '@ein/ui/lib';
import { openDialog, uploadSummaryByTarget } from '@ein/ui/signals';
import { ActionIcon, Card, Group, Skeleton, Stack, Text, Tooltip } from '@mantine/core';
import { useSignals } from '@preact/signals-react/runtime';
import { useCategoryStatus } from '../hooks/useStagingStatus.ts';
import { type CategorySegmentKey, categorySegments, categoryStages, heldFiles } from '../lib/overview.ts';
import { ArrivalStages } from './ArrivalStages.tsx';
import { CategoryMosaic } from './CategoryMosaic.tsx';

/**
 * The status hues the parts of a category's bar wear: not started, under way, needing a person,
 * and neutral for what is not media. The two neutrals are at the bar's two ends, never side by side.
 */
const SEGMENT_COLORS: Record<CategorySegmentKey, string> = {
  preparing: WAITING_COLOR,
  ready: WORKLOAD_COLORS.running,
  undated: WORKLOAD_COLORS.queued,
  other: CANCELLED_COLOR,
};

/** A category's counts as the segments of a `StackedBar`. */
const barSegments = (counts: StagingFileCounts): BarSegment[] => categorySegments(counts).map((segment) => ({ ...segment, color: SEGMENT_COLORS[segment.key] }));

/** The route of `category`'s Edit dialog. */
export const editRoute = (category: string): string => `/staging/categories/${encodeURIComponent(category)}`;

type Props = {
  /** Whose staging area it is in. */
  user: string;
  category: StagingCategoryInfo;
  onOpen: () => void;
};

/**
 * One category on the overview: a mosaic of its newest media, what it is called and holds, a bar of
 * its files by how far along they are, and how many are arriving, waiting to be prepared and being grouped. What it
 * holds is counted for this card alone, and its name and pictures do not wait for that.
 * Clicking it (or Enter on it) opens its page; its pencil opens its Edit dialog.
 */
export function CategoryCard({ user, category, onOpen }: Props) {
  useSignals();
  const { status, error, eta } = useCategoryStatus(user, category.name);
  const uploads = uploadsUnder(uploadSummaryByTarget.value, category.path);
  const held = status && heldFiles(status.counts);
  return (
    <Card
      withBorder
      radius='md'
      padding='md'
      role='button'
      tabIndex={0}
      aria-label={`Open ${category.label}`}
      h='100%'
      style={{ cursor: 'pointer' }}
      onClick={onOpen}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget || (event.key !== 'Enter' && event.key !== ' ')) return;
        event.preventDefault();
        onOpen();
      }}
    >
      <Card.Section mb='md'>
        <CategoryMosaic path={category.path} held={held} />
      </Card.Section>
      <Stack gap='sm'>
        <Group justify='space-between' wrap='nowrap' align='center'>
          <Text fw={600} truncate>{category.label}</Text>
          <Tooltip label='Edit'>
            <ActionIcon
              variant='subtle'
              color='gray'
              aria-label={`Edit ${category.label}`}
              onClick={(event) => {
                event.stopPropagation();
                openDialog(editRoute(category.name));
              }}
            >
              <TablerIcon name='pencil' size={18} />
            </ActionIcon>
          </Tooltip>
        </Group>
        {status && held !== undefined
          ? (
            <>
              {held > 0
                ? <StackedBar segments={barSegments(status.counts).filter((segment) => segment.value > 0)} height={10} />
                : <Text size='sm' c='dimmed'>Nothing here yet.</Text>}
              <Text size='xs' c='dimmed'>
                {countOf(held, 'file', 'files')} · {formatBytes(status.counts.bytes)}
              </Text>
              <ArrivalStages stages={categoryStages(status, uploads)} eta={eta} />
            </>
          )
          : error
          ? <Text size='sm' c='red'>Its files could not be counted: {error.message}</Text>
          : (
            <>
              <Skeleton height={10} />
              <Text size='xs' c='dimmed'>Counting its files…</Text>
            </>
          )}
      </Stack>
    </Card>
  );
}
