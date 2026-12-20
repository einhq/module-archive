import { TablerIcon } from '@ein/ui/components';
import { Anchor, Group, Stack, Text } from '@mantine/core';
import type { ReactNode } from 'react';
import type { EventCitation } from '@archive/timeline/api';
import { fileUrl } from '@ein/ui/lib';

/** A Riksarkivet image id, as church books and rolls are cited: `C0012345_00067`, `00012345_00067`. */
const IMAGE_ID = /\b(?:[A-Z]\d{7}|\d{8})_\d{5}\b/g;

/** `text` with each Riksarkivet image id in it a link to the image in Riksarkivet's viewer. */
const linked = (text: string): ReactNode[] => {
  const parts: ReactNode[] = [];
  let at = 0;
  for (const match of text.matchAll(IMAGE_ID)) {
    if (match.index > at) parts.push(text.slice(at, match.index));
    parts.push(
      <Anchor key={match.index} href={`https://sok.riksarkivet.se/bildvisning/${match[0]}`} target='_blank' rel='noopener noreferrer' inherit>
        {match[0]}
      </Anchor>,
    );
    at = match.index + match[0].length;
  }
  if (at < text.length) parts.push(text.slice(at));
  return parts;
};

/**
 * Where an event was read, one line each: the source, where in it, and what the citation says.
 * A citation of a kept file opens the file.
 */
export function Citations({ citations }: { citations: EventCitation[] }) {
  return (
    <Stack gap={0}>
      {citations.map((citation, i) => (
        <Group key={i} gap={4} wrap='nowrap' align='flex-start'>
          <TablerIcon name='book' size={13} color='var(--mantine-color-dimmed)' style={{ flexShrink: 0, marginTop: 2 }} />
          <Text size='xs' c='dimmed'>
            {citation.file
              ? (
                <Anchor href={fileUrl(citation.file)} target='_blank' rel='noopener' inherit>
                  {citation.title}
                </Anchor>
              )
              : linked(citation.title)}
            {citation.page && <>, {linked(citation.page)}</>}
            {citation.note && <>: {citation.note}</>}
          </Text>
        </Group>
      ))}
    </Stack>
  );
}
