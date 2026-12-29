import { baseName, countOf, mediaItemFrom, thumbnailUrl } from '@ein/ui/lib';
import { openMediaAt } from '@ein/ui/signals';
import { Group, UnstyledButton } from '@mantine/core';

const GAP = 2;

type Props = {
  paths: string[];
  /** How many are shown. */
  count: number;
  /** How wide and tall each is, in px. */
  size?: number;
};

/**
 * Up to `count` of a row's pictures, spread over them, in the width of `count`, so the rows' names stand in line; one without a
 * thumbnail leaves its square empty. A click opens the viewer there, which steps through all of the row's.
 */
export function Samples({ paths, count, size = 36 }: Props) {
  const shown = paths.length <= count ? paths : Array.from({ length: count }, (_, i) => paths[Math.floor((i * paths.length) / count)]);
  return (
    <Group gap={GAP} wrap='nowrap' w={count * (size + GAP) - GAP} style={{ flexShrink: 0 }}>
      {shown.map((path) => (
        <UnstyledButton
          key={path}
          w={size}
          h={size}
          title={paths.length === 1 ? 'View the picture' : `View the ${countOf(paths.length, 'picture', 'pictures')}`}
          aria-label={`View ${baseName(path)}`}
          onClick={() => openMediaAt(paths.indexOf(path), paths.map((each) => mediaItemFrom({ path: each })))}
          style={{ background: 'var(--mantine-color-default-border)', borderRadius: 4, overflow: 'hidden' }}
        >
          <img
            src={thumbnailUrl(path, true)}
            alt=''
            loading='lazy'
            style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
            onError={(event) => {
              event.currentTarget.style.visibility = 'hidden';
            }}
          />
        </UnstyledButton>
      ))}
    </Group>
  );
}
