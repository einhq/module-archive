import type { CameraProposal, UnnamedMedia } from '@archive/camera/api';
import type { StagingCategoryStatus } from '@archive/staging/api';
import { TablerIcon } from '@ein/ui/components';
import { useAccessIds, usePersistedState, usePhone } from '@ein/ui/hooks';
import { canWrite, countOf, shq } from '@ein/ui/lib';
import { dialogPath, execCommand, notify, openDialog } from '@ein/ui/signals';
import { ActionIcon, Alert, Anchor, Box, Button, Checkbox, Group, Stack, Text, Tooltip } from '@mantine/core';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { adoptProposal, registerRoute } from '../../camera/lib/link-camera.ts';
import { CameraDialog } from '../../media/components/SetCameraAction.tsx';
import { useCameraScan } from '../hooks/useCameraScan.ts';
import { takeoutLabel, unnamedKey, unnamedLabel, unnamedRows } from '../lib/camera-rows.ts';
import { dirOf } from '../lib/folders.ts';
import { frameStyle, SECTION_METRICS } from './GroupSection.tsx';
import { Samples } from './Samples.tsx';

/** How many rows of each kind are listed before Show all. */
const SHOWN = 5;

/** How many of a row's pictures it shows, on a phone and wider. */
const SAMPLES = { phone: 2, desktop: 5 };

/** How many files one shell call marks. */
const DISMISS_CHUNK = 50;

/** How tall the folded card's one line is. */
const FOLDED_PX = 44;

const pictures = (count: number): string => countOf(count, 'picture', 'pictures');

type Props = {
  category: StagingCategoryStatus;
  /** Pictures got their camera, or were put aside. */
  onChanged: () => void;
};

/**
 * The category's pictures and videos no camera is linked to (`camera-scan --within`), as a card at
 * the head of its Sort stream, framed like a group's: a row per unregistered camera they name, with
 * Register… (or Add fingerprint, for a camera registered under that name that files cannot be
 * matched to), and a row per folder and source of those that name none, the folders of a Google
 * Photos export in one that opens to them. The header's Camera… says which registered camera took
 * the checked rows of the latter, or all of them when none is checked. A row's ✕ marks its files
 * `cameraDismissed`, and they are not asked about again: the row leaves at once, and is back when
 * that fails. The card folds to one line, and stays so for the category in this browser.
 *
 * Rendered while the category has such files (`counts.noCamera`). Nothing is drawn when none of them
 * is to be asked about, such as screenshots.
 */
export function CamerasCard({ category, onChanged }: Props) {
  const phone = usePhone();
  const access = useAccessIds();
  const { left, error, read, leave, back } = useCameraScan(category);
  const [shown, setShown] = usePersistedState<'open' | 'folded'>(`staging.cameras:${category.path}`, 'open');
  const [checked, setChecked] = useState<ReadonlySet<string>>(() => new Set());
  const [choosing, setChoosing] = useState<string[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [foldersShown, setFoldersShown] = useState(false);

  const changed = () => {
    read();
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
        <Alert color='red' variant='light'>Could not look for pictures without a camera: {error}</Alert>
      </Box>
    );
  }
  if (!left || left.proposals.length + left.unnamed.length === 0) return null;

  const { proposals, unnamed } = left;
  const folded = shown === 'folded';
  const total = [...proposals, ...unnamed].reduce((sum, each) => sum + each.paths.length, 0);
  const rows = unnamedRows(unnamed);
  const checkedOf = (groups: UnnamedMedia[]) => groups.filter((group) => checked.has(unnamedKey(group)));
  const picked = checkedOf(unnamed);
  const chosenPaths = (picked.length > 0 ? picked : unnamed).flatMap((group) => group.paths);

  const samples = Math.min(phone ? SAMPLES.phone : SAMPLES.desktop, Math.max(...[...proposals, ...unnamed].map((each) => each.paths.length)));

  const say = (err: unknown) => setFailed(err instanceof Error ? err.message : String(err));

  const mark = async (paths: string[], dismissed: boolean) => {
    for (let i = 0; i < paths.length; i += DISMISS_CHUNK) {
      await execCommand(paths.slice(i, i + DISMISS_CHUNK).map((path) => `attrs ${dismissed ? '-J cameraDismissed=true' : '-d cameraDismissed'} ${shq(path)}`).join(' && '));
    }
  };

  const askAgain = async (paths: string[]) => {
    try {
      await mark(paths, false);
    } catch (err) {
      say(err);
    }
    back(paths);
    onChanged();
  };

  const dismiss = async (paths: string[]) => {
    setFailed(null);
    const marking = mark(paths, true);
    leave(paths, marking);
    try {
      await marking;
      notify({
        message: `${pictures(paths.length)} will not be asked about again`,
        action: { label: 'Undo', onClick: () => void askAgain(paths) },
      });
    } catch (err) {
      say(err);
    }
    onChanged();
  };

  const adopt = async (key: string, proposal: CameraProposal & { paths: string[] }) => {
    setBusy(key);
    setFailed(null);
    try {
      const linked = await adoptProposal(proposal);
      notify({ message: `${countOf(linked, 'file', 'files')} linked to ${proposal.existingName}`, color: 'green' });
      leave(proposal.paths);
      changed();
    } catch (err) {
      say(err);
    } finally {
      setBusy(null);
    }
  };

  const register = (proposal: CameraProposal) => {
    registering.current = true;
    openDialog(registerRoute(proposal, true));
  };

  /** A checkbox for some of the groups that name no camera: it checks those not checked, or none of them once all are. */
  const checkbox = (groups: UnnamedMedia[], label: string) => {
    const on = checkedOf(groups).length;
    return (
      <Checkbox
        size='xs'
        checked={groups.length > 0 && on === groups.length}
        indeterminate={on > 0 && on < groups.length}
        onChange={() =>
          setChecked((previous) => {
            const next = new Set(previous);
            for (const key of groups.map(unnamedKey)) on === groups.length ? next.delete(key) : next.add(key);
            return next;
          })}
        aria-label={label}
        styles={{ input: { cursor: 'pointer' } }}
      />
    );
  };

  const row = (key: string, paths: string[], name: string, lead: ReactNode, title: ReactNode, facts: string, action?: ReactNode, inset = false) => (
    <Group key={key} gap='sm' wrap='nowrap' pl={inset ? 'md' : 0} data-camera-row>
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
          onClick={() =>
            void dismiss(paths)}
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

  /** A row for one group that names no camera, its folder called `folder`. */
  const groupRow = (group: UnnamedMedia, { folder, source }: { folder: string; source?: string }, inset = false) =>
    row(
      unnamedKey(group),
      group.paths,
      folder,
      checkbox([group], `Check ${folder}`),
      <Anchor component={Link} to={folderRoute(group.folder)} inherit c='inherit'>{folder}</Anchor>,
      [`${pictures(group.paths.length)} naming no camera`, source].filter(Boolean).join(' · '),
      undefined,
      inset,
    );

  const hidden = Math.max(0, proposals.length - SHOWN) + Math.max(0, rows.length - SHOWN);
  const cut = <T,>(all: T[]): T[] => showAll ? all : all.slice(0, SHOWN);

  const fold = (
    <Tooltip label={folded ? 'Show the cameras and folders' : 'Fold to one line'}>
      <ActionIcon
        variant='subtle'
        color='gray'
        aria-label={folded ? 'Show the pictures without a camera' : 'Fold the pictures without a camera'}
        aria-expanded={!folded}
        onClick={() => setShown(folded ? 'open' : 'folded')}
      >
        <TablerIcon name={folded ? 'chevron-down' : 'chevron-up'} size={18} />
      </ActionIcon>
    </Tooltip>
  );

  if (folded) {
    return (
      <Box px='md' pb={12} data-cameras-card='folded'>
        <Group px='sm' h={FOLDED_PX} gap={6} wrap='nowrap' style={frameStyle(false, false)}>
          <TablerIcon name='camera-question' size={16} />
          <Text size='sm' c='dimmed' truncate style={{ flex: 1 }}>{pictures(total)} without a camera</Text>
          {fold}
        </Group>
      </Box>
    );
  }

  return (
    <Box px='md' pb={12} data-cameras-card>
      <Box px='sm' pb={10} style={frameStyle(false, false)}>
        <Group gap='sm' mih={phone ? SECTION_METRICS.phone.header : SECTION_METRICS.desktop.header} py={phone ? 8 : 0} align='center' wrap='nowrap'>
          {unnamed.length > 1 && checkbox(unnamed, 'Check every folder that names no camera')}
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
            <Tooltip label={`Say which camera took ${picked.length > 0 ? 'the checked' : 'all'} ${pictures(chosenPaths.length)} that name none`}>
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
          {fold}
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
          {cut(rows).flatMap((each) => {
            if (each.kind === 'folder') return [groupRow(each.group, unnamedLabel(category.path, each.group))];
            const paths = each.groups.flatMap((group) => group.paths);
            const folders = new Set(each.groups.map((group) => group.folder)).size;
            return [
              row(
                'takeout',
                paths,
                'the Google Photos export',
                checkbox(each.groups, 'Check the Google Photos export'),
                'Google Photos export',
                [`${pictures(paths.length)} naming no camera`, folders > 1 ? `${folders.toLocaleString()} folders` : ''].filter(Boolean).join(' · '),
                <Tooltip label={foldersShown ? 'Hide its folders' : 'Show its folders'}>
                  <ActionIcon
                    variant='subtle'
                    color='gray'
                    aria-label={foldersShown ? 'Hide the folders of the Google Photos export' : 'Show the folders of the Google Photos export'}
                    aria-expanded={foldersShown}
                    onClick={() => setFoldersShown(!foldersShown)}
                  >
                    <TablerIcon name={foldersShown ? 'chevron-up' : 'chevron-down'} size={16} />
                  </ActionIcon>
                </Tooltip>,
              ),
              ...(foldersShown ? each.groups.map((group) => groupRow(group, takeoutLabel(each.base, group), true)) : []),
            ];
          })}
        </Stack>
        {(hidden > 0 || showAll) && (
          <Button size='compact-xs' variant='subtle' mt={6} onClick={() => setShowAll(!showAll)}>
            {showAll ? 'Show fewer' : `Show ${hidden.toLocaleString()} more`}
          </Button>
        )}
        {failed && <Alert color='red' variant='light' mt='sm' withCloseButton onClose={() => setFailed(null)}>{failed}</Alert>}
      </Box>
      {choosing && (
        <CameraDialog
          paths={choosing}
          onClose={() => setChoosing(null)}
          onDone={(said) => {
            // What the files say is for the scan to tell; a camera, or none of them, is an answer.
            if (said !== 'clear') leave(choosing);
            setChecked(new Set());
            changed();
          }}
        />
      )}
    </Box>
  );
}
