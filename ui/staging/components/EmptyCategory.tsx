import type { StagingCategoryInfo } from '@archive/staging/api';
import { EmptyState, TablerIcon } from '@ein/ui/components';
import { addToQueue } from '@ein/ui/signals';
import { Button, FileButton, Stack, Text } from '@mantine/core';

/** What a category that holds nothing says on its Sort and Files tabs: how files get into it, with an Upload. */
export function EmptyCategory({ category }: { category: StagingCategoryInfo }) {
  return (
    <EmptyState
      title={`Nothing in ${category.label} yet`}
      actions={
        <FileButton multiple onChange={(files) => files.length > 0 && addToQueue(files, category.uploadPath, { label: category.label })}>
          {(props) => <Button {...props} variant='light' leftSection={<TablerIcon name='upload' size={16} />}>Upload</Button>}
        </FileButton>
      }
    >
      <Stack gap='xs' align='center'>
        <Text size='sm'>
          Upload pictures, videos and recordings, or drop them anywhere on this page. They wait here, seen only by you, until you put them in an album.
        </Text>
        <Text size='sm' c='dimmed'>See Info for SFTP and phone backup.</Text>
      </Stack>
    </EmptyState>
  );
}
