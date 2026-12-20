import { ActionIcon, Anchor, Group, Text } from '@mantine/core';
import { useState } from 'react';
import { TablerIcon } from '@ein/ui/components';
import { fileUrl, formatBytes } from '@ein/ui/lib';
import type { SourceFile } from '@archive/sources/api';

/**
 * The files a node was read from (`source-list`), one row each: the file to download, and its
 * size. A link whose file is gone says so. With `onRemove`, each row has a button that takes the
 * source away, pressed twice: the first press asks, the second removes.
 */
export function SourceFiles({ files, onRemove }: { files: SourceFile[]; onRemove?: (file: SourceFile) => void }) {
  const [asking, setAsking] = useState<string | null>(null);
  return (
    <>
      {files.map((file) => (
        <Group key={file.path} gap={6} wrap='nowrap' justify='space-between'>
          <Group gap={6} wrap='nowrap' style={{ minWidth: 0 }}>
            <TablerIcon name='file-text' size={15} color='var(--mantine-color-dimmed)' style={{ flexShrink: 0 }} />
            {file.missing
              ? <Text size='sm' c='dimmed' truncate>{file.name}</Text>
              : <Anchor href={fileUrl(file.path)} download={file.name} size='sm' truncate>{file.name}</Anchor>}
          </Group>
          <Group gap={4} wrap='nowrap' style={{ flexShrink: 0 }}>
            <Text size='xs' c='dimmed'>{file.missing ? 'missing' : formatBytes(file.size)}</Text>
            {onRemove && (
              <ActionIcon
                variant={asking === file.path ? 'light' : 'subtle'}
                color={asking === file.path ? 'red' : 'gray'}
                size='sm'
                aria-label={asking === file.path ? `Remove ${file.name}` : `Remove ${file.name}?`}
                title={asking === file.path ? 'Press again to remove' : 'Remove this source'}
                onClick={() => {
                  if (asking !== file.path) return setAsking(file.path);
                  setAsking(null);
                  onRemove(file);
                }}
                onBlur={() => setAsking((now) => (now === file.path ? null : now))}
              >
                <TablerIcon name={asking === file.path ? 'trash' : 'x'} size={14} />
              </ActionIcon>
            )}
          </Group>
        </Group>
      ))}
    </>
  );
}
