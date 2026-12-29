import { Box, Group, Stack, Text, Title } from '@mantine/core';
import type { ReactNode } from 'react';

/** Decisions of one kind under what they have in common, with what is done to all of them beside it. */
export function DecisionSection({ title, about, action, children }: { title: string; about: string; action?: ReactNode; children: ReactNode }) {
  return (
    <Box component='section'>
      <Group justify='space-between' align='flex-end' gap='xs' mb={10}>
        <div>
          <Title order={3} size='h5' lh={1.4}>{title}</Title>
          <Text size='xs' c='dimmed'>{about}</Text>
        </div>
        {action}
      </Group>
      <Stack gap='xs'>{children}</Stack>
    </Box>
  );
}
