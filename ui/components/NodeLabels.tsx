import { Anchor, Badge, Group, TagsInput } from '@mantine/core';
import { signal } from '@preact/signals-react';
import { useSignals } from '@preact/signals-react/runtime';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import type { LabelEntry } from '@ein/api';
import { paramsFromFilters, shq } from '@ein/ui/lib';
import { execCommand } from '@ein/ui/signals';

/** Bumped by whatever labels nodes, so a shown node's labels are read again. */
const labelsVersion = signal(0);

/** Say that labels changed outside a `NodeLabels`, such as a selection labeled from its bar. */
export const labelsChanged = () => {
  labelsVersion.value++;
};

/** A label is one word: `label` refuses whitespace and slashes, so typed text splits into words. */
export const labelWords = (raw: string): string[] => raw.split(/[\s,]+/).map((word) => word.replace(/\//g, '-')).filter(Boolean);

/** A node's labels, read again whenever `labelsChanged` is said; none while another node's are all there is. */
function useNodeLabels(path: string): string[] {
  useSignals();
  const version = labelsVersion.value;
  const [read, setRead] = useState<{ path: string; labels: string[] }>({ path, labels: [] });

  useEffect(() => {
    let cancelled = false;
    execCommand<string[]>(`label list ${shq(path)}`)
      .then((list) => !cancelled && setRead({ path, labels: list ?? [] }))
      .catch(() => !cancelled && setRead({ path, labels: [] }));
    return () => {
      cancelled = true;
    };
  }, [path, version]);

  return read.path === path ? read.labels : [];
}

type Props = {
  /** The labeled node: an album, a person, a location, a camera or a file. */
  path: string;
  /** Space above the row, as the other lines of a header's meta keep. */
  mt?: number;
};

/**
 * A node's labels as tags, each opening the label's page. They are changed in the node's edit
 * dialog, through `LabelsField`. The tags are opaque and outlined, so they read on a header's
 * coloured pattern. Nothing is drawn for a node without labels.
 */
export function NodeLabels({ path, mt }: Props) {
  const labels = useNodeLabels(path);
  if (labels.length === 0) return null;

  return (
    <Group gap={6} mt={mt} wrap='wrap' style={{ minWidth: 0 }} aria-label='Labels'>
      {labels.map((label) => (
        <Badge key={label} variant='default' tt='none' fw={500}>
          <Anchor component={Link} to={`/search?${paramsFromFilters({ tags: [label] })}`} size='xs' fw={500} c='inherit' underline='hover'>
            {label}
          </Anchor>
        </Badge>
      ))}
    </Group>
  );
}

type LabelsDraft = {
  value: string[];
  /** Whether the draft differs from the node's labels. */
  changed: boolean;
  onChange: (labels: string[]) => void;
  /** Adds and removes what the draft changed, with `label`, and says so through `labelsChanged`. */
  save: () => Promise<void>;
};

/**
 * A node's labels as an edit dialog's draft: read each time the dialog opens, written by `save`
 * as the dialog's other fields are.
 */
export function useLabelsDraft(path: string, opened: boolean): LabelsDraft {
  const [saved, setSaved] = useState<string[]>([]);
  const [value, setValue] = useState<string[]>([]);

  useEffect(() => {
    if (!opened) return;
    let cancelled = false;
    setSaved([]);
    setValue([]);
    execCommand<string[]>(`label list ${shq(path)}`)
      .then((list) => {
        if (cancelled) return;
        setSaved(list ?? []);
        setValue(list ?? []);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [path, opened]);

  const added = value.filter((label) => !saved.includes(label));
  const removed = saved.filter((label) => !value.includes(label));
  const save = async () => {
    if (added.length > 0) await execCommand(`label add ${shq(path)} ${added.map(shq).join(' ')}`);
    if (removed.length > 0) await execCommand(`label remove ${shq(path)} ${removed.map(shq).join(' ')}`);
    if (added.length > 0 || removed.length > 0) labelsChanged();
  };

  const onChange = useCallback((next: string[]) => setValue([...new Set(next.flatMap(labelWords))]), []);

  return { value, changed: added.length > 0 || removed.length > 0, onChange, save };
}

/** The labels of something that is not made yet, as `LabelsField` edits them. */
export function useNewLabels(): Pick<LabelsDraft, 'value' | 'onChange'> {
  const [value, setValue] = useState<string[]>([]);
  return { value, onChange: useCallback((next: string[]) => setValue([...new Set(next.flatMap(labelWords))]), []) };
}

/** A dialog's box for labels: those in use, `known`, are offered as completions, and a new word is a new label. */
export function LabelsInput({ known, value, onChange, onFocus, autoFocus }: {
  known: string[];
  value: string[];
  onChange: (labels: string[]) => void;
  onFocus?: () => void;
  /** Whether the box has the keyboard as its dialog opens. */
  autoFocus?: boolean;
}) {
  const [typed, setTyped] = useState('');
  const offered = useMemo(() => {
    const picked = new Set(value.map((label) => label.toLowerCase()));
    const search = typed.trim().toLowerCase();
    return known.filter((label) => !picked.has(label.toLowerCase()) && label.toLowerCase().includes(search));
  }, [known, value, typed]);
  /** The box wants its list; it is open only while there is something in it. */
  const [listWanted, setListWanted] = useState(false);
  return (
    <TagsInput
      data-autofocus={autoFocus || undefined}
      label='Labels'
      description='Pick a label in use or type a new one. A space starts the next label.'
      placeholder='e.g. sailing'
      data={offered}
      filter={({ options }) => options}
      // An open list takes Escape from the dialog, so one with nothing in it must not count as open.
      dropdownOpened={listWanted && offered.length > 0}
      onDropdownOpen={() => setListWanted(true)}
      onDropdownClose={() => setListWanted(false)}
      onFocus={onFocus}
      // A box that never showed its list is not told to close it.
      onBlur={() => setListWanted(false)}
      searchValue={typed}
      onSearchChange={setTyped}
      value={value}
      onChange={onChange}
      splitChars={[',', ' ']}
      clearable
    />
  );
}

export type LabelsFieldProps = { draft: Pick<LabelsDraft, 'value' | 'onChange'> };

/**
 * A dialog's labels field, with the labels already in use offered as completions. They are read once
 * the field is used: counting them goes over everything in EiN, which most dialogs need not wait for.
 */
export function LabelsField({ draft }: LabelsFieldProps) {
  const [used, setUsed] = useState(false);
  const [known, setKnown] = useState<string[]>([]);

  useEffect(() => {
    if (!used) return;
    let cancelled = false;
    execCommand<LabelEntry[]>('label list')
      .then((labels) => !cancelled && setKnown((labels ?? []).map((entry) => entry.label).toSorted((a, b) => a.localeCompare(b))))
      // Without them a label is typed, not picked.
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [used]);

  return <LabelsInput known={known} value={draft.value} onChange={draft.onChange} onFocus={() => setUsed(true)} />;
}
