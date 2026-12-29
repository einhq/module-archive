import { TablerIcon } from '@ein/ui/components';
import { ActionIcon, Box, Button, Loader, Text, UnstyledButton } from '@mantine/core';
import type { ReactNode } from 'react';
import type { DuplicateDecisionsHandle } from '../hooks/useDuplicateDecisions.ts';
import type { Decision } from '../lib/duplicate-decisions.ts';

type RowProps = {
  id: string;
  /** The keys act on it. */
  current: boolean;
  /** Addresses of up to three of its pictures; one still unknown leaves its place empty. */
  pictures: readonly (string | undefined)[];
  /** What it is about. */
  children: ReactNode;
  actions: ReactNode;
  opened: boolean;
  onToggle: () => void;
  /** What it shows opened, drawn only then. */
  sheet: () => ReactNode;
};

/** One decision to make about many files: some of its pictures, what it is about, what to do, and all of its pictures once it is opened. */
export function DecisionRow({ id, current, pictures, children, actions, opened, onToggle, sheet }: RowProps) {
  return (
    <Box className='mrx-decision' data-decision={id} aria-current={current || undefined}>
      <div className='mrx-decision-line'>
        <UnstyledButton className='mrx-decision-peek' tabIndex={-1} aria-hidden onClick={onToggle}>
          {pictures.map((src, at) => <Picture key={at} src={src} />)}
        </UnstyledButton>
        <Box style={{ minWidth: 0 }}>{children}</Box>
        <div className='mrx-decision-actions'>{actions}</div>
        <ActionIcon
          className='mrx-decision-open'
          variant='subtle'
          color='gray'
          size={32}
          aria-expanded={opened}
          aria-label={opened ? 'Hide the photos' : 'Show the photos'}
          onClick={onToggle}
        >
          <TablerIcon name='chevron-down' size={18} />
        </ActionIcon>
      </div>
      {opened && <div className='mrx-decision-sheet'>{sheet()}</div>}
    </Box>
  );
}

/** A picture in a fixed place, which stays empty while its address is unknown or it cannot be drawn. */
export function Picture({ src, alt = '', side }: { src: string | undefined; alt?: string; side?: 'keeps' | 'goes' }) {
  return (
    <img
      key={src}
      src={src}
      alt={alt}
      loading='lazy'
      draggable={false}
      data-side={side}
      onError={(event) => {
        event.currentTarget.style.visibility = 'hidden';
      }}
    />
  );
}

type DecidedProps = {
  /** What the decision is about, by its id. */
  id: string;
  current?: boolean;
  decisions: DuplicateDecisionsHandle;
  /** It, as long as it is there to decide on. */
  children?: ReactNode;
};

/**
 * Something to decide on, or what was decided about it in its place: what that does or did, with
 * Undo, or Stop while more of it is to come. A decision that ended early stands over what is left.
 */
export function Decided({ id, current, decisions, children }: DecidedProps) {
  const decision = decisions.decisions.get(id);
  if (!decision) return children;
  return (
    <>
      <Box className='mrx-decided' data-decided={id} aria-current={current || undefined}>
        <DecisionLine decision={decision} decisions={decisions} />
      </Box>
      {decision.partial && children}
    </>
  );
}

/** What a decision does or did, and how to take it back. */
export function DecisionLine({ decision, decisions }: { decision: Decision; decisions: DuplicateDecisionsHandle }) {
  const { id, stage, text, stoppable, partial } = decision;
  return (
    <>
      {stage === 'done' ? <TablerIcon name={partial ? 'alert-triangle' : 'check'} size={16} /> : <Loader size={14} color='gray' style={{ flex: 'none' }} />}
      <Text size='sm' style={{ minWidth: 0, overflowWrap: 'anywhere' }}>{text}</Text>
      {stoppable && <Button size='compact-sm' variant='subtle' onClick={() => decisions.stop(id)}>Stop</Button>}
      {!stoppable && stage !== 'undoing' && <Button size='compact-sm' variant='subtle' onClick={() => decisions.undo(id)}>Undo</Button>}
    </>
  );
}
