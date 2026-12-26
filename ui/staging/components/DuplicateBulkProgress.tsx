import { Button, Group, Progress, Stack, Text } from '@mantine/core';
import type { DuplicateBulk } from '../lib/duplicate-decisions.ts';
import { bulkLine, bulkPercent } from '../lib/duplicate-sets.ts';

/** How far a **Remove all** run is, with Stop, which ends it once the call in flight is done. */
export function DuplicateBulkProgress({ bulk, onStop }: { bulk: DuplicateBulk; onStop: () => void }) {
  return (
    <Stack gap={4} px='md' pt='md' style={{ flexShrink: 0 }}>
      <Group justify='space-between'>
        <Text size='sm'>{bulkLine(bulk)}</Text>
        <Button size='compact-xs' variant='subtle' disabled={bulk.stopping} onClick={onStop}>
          {bulk.stopping ? 'Stopping…' : 'Stop'}
        </Button>
      </Group>
      <Progress value={bulkPercent(bulk.dropped, bulk.remaining)} animated={!bulk.stopping} />
    </Stack>
  );
}
