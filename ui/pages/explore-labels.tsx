import { Anchor, Group, Text } from '@mantine/core';
import { Link } from 'react-router-dom';
import type { LabelEntry } from '@ein/api';
import type { LabelModelSummary } from '@archive/labels/api';
import { ExploreSection, TablerIcon } from '@ein/ui/components';
import { useCommand } from '@ein/ui/hooks';
import { paramsFromFilters } from '@ein/ui/lib';

/** A vocabulary word is offered as a label once this many pictures look like it. */
const MIN_SUGGESTED = 5;

/** The Search page asking for one label: the albums that carry it or hold a picture that does. */
const labelTo = (label: string): string => `/search?${paramsFromFilters({ tags: [label] })}`;

/**
 * The Search landing's Labels section (`archive.explore-labels`): every label, the most used first,
 * then the vocabulary's words that pictures look like but nothing carries yet (`label-model list`),
 * most matched first. Either opens the Search page asking for it, where what else looks like it can
 * be labeled. Nothing while there is neither.
 */
export default function ExploreLabels() {
  const { data, loading } = useCommand<LabelEntry[]>('label list');
  const { data: models, loading: modelsLoading } = useCommand<LabelModelSummary[]>('label-model list');
  const labels = (data ?? []).toSorted((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  const inUse = new Set(labels.map((entry) => entry.label));
  const offered = (models ?? [])
    .filter((model) => model.source === 'vocabulary' && !inUse.has(model.label) && model.matches >= MIN_SUGGESTED)
    .toSorted((a, b) => b.matches - a.matches || a.label.localeCompare(b.label));
  if (!loading && !modelsLoading && labels.length === 0 && offered.length === 0) return null;

  return (
    <ExploreSection icon='tag' title='Labels'>
      <Group gap='6px 18px'>
        {labels.map(({ label, count }) => (
          <Anchor key={label} component={Link} to={labelTo(label)} size='sm' c='var(--mrx-text-primary)'>
            {label} <Text span inherit c='dimmed' style={{ fontVariantNumeric: 'tabular-nums' }}>{count.toLocaleString()}</Text>
          </Anchor>
        ))}
        {offered.map(({ label, matches, matchesCapped }) => (
          <Anchor
            key={label}
            component={Link}
            to={labelTo(label)}
            size='sm'
            c='dimmed'
            title={`A suggested label: ${matches}${matchesCapped ? '+' : ''} pictures look like it, and nothing carries it yet`}
          >
            <TablerIcon name='sparkles' size={14} style={{ marginRight: 4, verticalAlign: -2 }} />
            {label}
          </Anchor>
        ))}
      </Group>
    </ExploreSection>
  );
}
