import type { CameraProposal, FolderScanResult } from '@archive/camera/api';
import type { StagingCategoryStatus } from '@archive/staging/api';
import { TablerIcon } from '@ein/ui/components';
import { useAccessIds, useCommand, usePhone } from '@ein/ui/hooks';
import { canWrite, countOf, shq, thumbnailUrl } from '@ein/ui/lib';
import { dialogPath, execCommand, notify, openDialog } from '@ein/ui/signals';
import { ActionIcon, Alert, Anchor, Box, Button, Checkbox, Group, Stack, Text, Tooltip } from '@mantine/core';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { adoptProposal, registerRoute } from '../../camera/lib/link-camera.ts';
import { CameraDialog } from '../../media/components/SetCameraAction.tsx';
import { unnamedKey, unnamedLabel } from '../lib/camera-rows.ts';
import { dirOf } from '../lib/folders.ts';
import { frameStyle, SECTION_METRICS } from './GroupSection.tsx';

/** How many rows of each kind are listed before Show all. */
const SHOWN = 5;

/** How many of a row's pictures it shows, on a phone and wider. */
const SAMPLES = { phone: 2, desktop: 5 };

const THUMB_PX = 36;

/** How many files one shell call marks. */
const DISMISS_CHUNK = 50;

const pictures = (count: number): string => countOf(count, 'picture', 'pictures');

type Props = {
  category: StagingCategoryStatus;
  /** Pictures got their camera, or were put aside. */
  onChanged: () => void;
};

/** Up to `count` of a row's pictures, spread over them, in the width of `count`, so the rows' names stand in line; one without a thumbnail leaves its square empty. */
function Samples({ paths, count }: { paths: string[]; count: number }) {
  const shown = paths.length <= count ? paths : Array.from({ length: count }, (_, i) => paths[Math.floor((i * paths.length) / count)]);
  return (
    <Group gap={2} wrap='nowrap' w={count * (THUMB_PX + 2) - 2} style={{ flexShrink: 0 }}>
      {shown.map((path) => (
        <Box key={path} w={THUMB_PX} h={THUMB_PX} style={{ background: 'var(--mantine-color-default-border)', borderRadius: 4, overflow: 'hidden' }}>
          <img
            src={thumbnailUrl(path, true)}
            alt=''
            loading='lazy'
            style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
            onError={(event) => {
              event.currentTarget.style.visibility = 'hidden';
            }}
          />
        </Box>
      ))}
    </Group>
  );
}

/**
 * The category's pictures and videos no camera is linked to (`camera-scan --within`), as a card at
 * the head of its Sort stream, framed like a group's: a row per unregistered camera they name, with
 * Register… (or Add fingerprint, for a camera registered under that name that files cannot be
 * matched to), and a row per folder and source of those that name none. The header's Camera… says
 * which registered camera took the checked rows of the latter, or all of them when none is checked.
 * A row's ✕ marks its files `cameraDismissed`, and they are not asked about again.
 *
 * Rendered while the category has such files (`counts.noCamera`), and read again as that number
 * changes, but not while files are still being read, when it changes all the time. Nothing is drawn
 * when none of them is to be asked about, such as screenshots.
 */
export function CamerasCard({ category, onChanged }: Props) {
  const phone = usePhone();
  const access = useAccessIds();
  const { data, error, refetch } = useCommand<FolderScanResult>(`camera-scan --within ${shq(category.path)}`);
  const [checked, setChecked] = useState<ReadonlySet<string>>(() => new Set());
  const [choosing, setChoosing] = useState<string[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);

  const { indexing, noCamera } = category.counts;
  const read = useRef(noCamera);
  useEffect(() => {
    if (indexing > 0 || read.current === noCamera) return;
    read.current = noCamera;
    void refetch();
  }, [indexing, noCamera, refetch]);

  const changed = () => {
    setChecked(new Set());
    void refetch();
    onChanged();
  };

  // Registering is the shell's dialog, which says nothing back: once it is closed, what is left is read again.
  const registering = useRef(false);
  const changedRef = useRef(changed);
  changedRef.current = changed;
  useEffect(() =>
    dialogPath.subscribe((path) => {
      if (path !== null || !registering.current) return;
      registering.current = false;
      changedRef.current();
    }), []);

  if (error) {
    return (
      <Box px='md' pb={12}>
        <Alert color='red' variant='light'>Could not look for pictures without a camera: {error.message}</Alert>
      </Box>
    );
  }
  if (!data || data.proposals.length + data.unnamed.length === 0) return null;

  const { proposals, unnamed } = data;
  const total = [...proposals, ...unnamed].reduce((sum, each) => sum + each.paths.length, 0);
  const chosen = checked.size > 0 ? unnamed.filter((group) => checked.has(unnamedKey(group))) : unnamed;
  const chosenPaths = chosen.flatMap((group) => group.paths);
  const allChecked = unnamed.length > 0 && unnamed.every((group) => checked.has(unnamedKey(group)));

  const samples = Math.min(phone ? SAMPLES.phone : SAMPLES.desktop, Math.max(...[...proposals, ...unnamed].map((each) => each.paths.length)));

  /** Run one row's action, saying on the card why when it fails. */
  const run = async (key: string, action: () => Promise<void>) => {
    setBusy(key);
    setFailed(null);
    try {
      await action();
      changed();
    } catch (err) {
      setFailed(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const mark = async (paths: string[], dismissed: boolean) => {
    for (let i = 0; i < paths.length; i += DISMISS_CHUNK) {
      await execCommand(paths.slice(i, i + DISMISS_CHUNK).map((path) => `attrs ${dismissed ? '-J cameraDismissed=true' : '-d cameraDismissed'} ${shq(path)}`).join(' && '));
    }
  };

  const dismiss = (key: string, paths: string[]) =>
    run(key, async () => {
      await mark(paths, true);
      notify({
        message: `${pictures(paths.length)} will not be asked about again`,
        action: { label: 'Undo', onClick: () => void run(key, () => mark(paths, false)) },
      });
    });

  const adopt = (key: string, proposal: CameraProposal) =>
    run(key, async () => {
      const linked = await adoptProposal(proposal);
      notify({ message: `${countOf(linked, 'file', 'files')} linked to ${proposal.existingName}`, color: 'green' });
    });

  const register = (proposal: CameraProposal) => {
    registering.current = true;
    openDialog(registerRoute(proposal, true));
  };

  const toggle = (key: string) =>
    setChecked((previous) => {
      const next = new Set(previous);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  const row = (key: string, paths: string[], name: string, lead: ReactNode, title: ReactNode, facts: string, action?: ReactNode) => (
    <Group key={key} gap='sm' wrap='nowrap' data-camera-row>
      {unnamed.length > 1 && <Box w={16} style={{ flexShrink: 0 }}>{lead}</Box>}
      <Samples paths={paths} count={samples} />
      <Box style={{ minWidth: 0, flex: 1 }}>
        <Text size='sm' truncate>{title}</Text>
        <Text size='xs' c='dimmed' truncate>{facts}</Text>
      </Box>
      {action}
      <Tooltip label='Leave them without a camera, stop asking'>
        <ActionIcon
          variant='subtle'
          color='gray'
          aria-label={`Stop asking about ${name}`}
          disabled={busy !== null}
          onClick={() =>
            void dismiss(key, paths)}
        >
          <TablerIcon name='x' size={14} />
        </ActionIcon>
      </Tooltip>
    </Group>
  );

  const folderRoute = (folder: string): string => {
    const dir = dirOf(category.path, folder);
    return `/staging?${new URLSearchParams({ c: category.name, ...(dir ? { dir } : {}) })}`;
  };

  const hidden = Math.max(0, proposals.length - SHOWN) + Math.max(0, unnamed.length - SHOWN);
  const cut = <T,>(rows: T[]): T[] => showAll ? rows : rows.slice(0, SHOWN);

  return (
    <Box px='md' pb={12} data-cameras-card>
      <Box px='sm' pb={10} style={frameStyle(false, false)}>
        <Group gap='sm' mih={phone ? SECTION_METRICS.phone.header : SECTION_METRICS.desktop.header} py={phone ? 8 : 0} align='center' wrap='nowrap'>
          {unnamed.length > 1 && (
            <Checkbox
              size='xs'
              checked={allChecked}
              indeterminate={checked.size > 0 && !allChecked}
              onChange={() => setChecked(allChecked ? new Set() : new Set(unnamed.map(unnamedKey)))}
              aria-label='Check every folder that names no camera'
              styles={{ input: { cursor: 'pointer' } }}
            />
          )}
          <Box style={{ minWidth: 0, flex: 1 }}>
            <Group gap={6} wrap='nowrap'>
              <TablerIcon name='camera-question' size={16} />
              <Text fw={600} truncate={!phone}>{pictures(total)} without a camera</Text>
            </Group>
            <Text size='xs' c='dimmed' mt={2} truncate={!phone}>
              {total === 1 ? 'Say which camera took it, and it gets its owner and its clock' : 'Say which camera took them, and they get its owner and its clock'}
            </Text>
          </Box>
          {unnamed.length > 0 && (
            <Tooltip label={`Say which camera took ${checked.size > 0 ? 'the checked' : 'all'} ${pictures(chosenPaths.length)} that name none`}>
              <Button
                size='compact-sm'
                variant='default'
                leftSection={<TablerIcon name='camera' size={14} />}
                disabled={busy !== null}
                onClick={() => setChoosing(chosenPaths)}
                style={{ flexShrink: 0 }}
              >
                Camera…
              </Button>
            </Tooltip>
          )}
        </Group>

        <Stack gap='xs'>
          {cut(proposals).map((proposal) => {
            const key = `camera:${proposal.serialNumber ?? `${proposal.make}|${proposal.model}`}`;
            const facts = [proposal.existingName ? `registered as ${proposal.existingName}, but unmatchable` : 'not registered', pictures(proposal.paths.length)].join(' · ');
            const mayAdopt = !proposal.existingOwnership || canWrite(proposal.existingOwnership, access);
            return row(
              key,
              proposal.paths,
              proposal.suggestedName,
              null,
              proposal.suggestedName,
              facts,
              proposal.existingPath
                ? mayAdopt && (
                  <Button size='compact-sm' variant='light' loading={busy === key} disabled={busy !== null} onClick={() => void adopt(key, proposal)}>Add fingerprint</Button>
                )
                : <Button size='compact-sm' variant='light' disabled={busy !== null} onClick={() => register(proposal)}>Register…</Button>,
            );
          })}
          {cut(unnamed).map((group) => {
            const key = unnamedKey(group);
            const { folder, source } = unnamedLabel(category.path, group);
            return row(
              key,
              group.paths,
              folder,
              (
                <Checkbox
                  size='xs'
                  checked={checked.has(key)}
                  onChange={() => toggle(key)}
                  aria-label={`Check ${folder}`}
                  styles={{ input: { cursor: 'pointer' } }}
                />
              ),
              <Anchor component={Link} to={folderRoute(group.folder)} inherit c='inherit'>{folder}</Anchor>,
              [`${pictures(group.paths.length)} naming no camera`, source].filter(Boolean).join(' · '),
            );
          })}
        </Stack>
        {(hidden > 0 || showAll) && (
          <Button size='compact-xs' variant='subtle' mt={6} onClick={() => setShowAll(!showAll)}>
            {showAll ? 'Show fewer' : `Show ${hidden.toLocaleString()} more`}
          </Button>
        )}
        {failed && <Alert color='red' variant='light' mt='sm' withCloseButton onClose={() => setFailed(null)}>{failed}</Alert>}
      </Box>
      {choosing && <CameraDialog paths={choosing} onClose={() => setChoosing(null)} onDone={changed} />}
    </Box>
  );
}
