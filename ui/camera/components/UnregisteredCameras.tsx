import { Alert, Badge, Box, Button, Card, Group, Stack, Text } from '@mantine/core';
import { PageLoader, TablerIcon } from '@ein/ui/components';
import { canWrite } from '@ein/ui/lib';
import { useAccessIds } from '@ein/ui/hooks';
import { openDialog } from '@ein/ui/signals';
import { useState } from 'react';
import type { ScanResult } from '@archive/camera/api';
import type { CameraProposal } from '../hooks/useCameras.ts';
import { registerRoute } from '../lib/link-camera.ts';

/**
 * A camera the archive has seen; the count is what makes it worth acting on.
 *
 * Two different actions, and the difference matters: a fingerprint nothing is
 * registered under is a new camera, but one whose name already exists belongs to
 * that camera — it just never carried the make, model or serial its files could
 * be matched by. Offering "Register" for the second kind would quietly build a
 * second copy of a camera the archive already knows. Adopting changes that
 * camera, so it is offered only to a reader who may.
 */
function ProposalCard({ proposal, onRegister, onAdopt, busy, canAdopt }: {
  proposal: CameraProposal;
  onRegister: () => void;
  onAdopt: () => void;
  busy: boolean;
  canAdopt: boolean;
}) {
  return (
    <Card radius='md' p={{ base: 'sm', sm: 'lg' }} h='100%'>
      <Stack gap='xs' h='100%' justify='space-between'>
        <Box style={{ minWidth: 0 }}>
          <Text fw={500} lineClamp={1}>
            {proposal.suggestedName}
          </Text>
          {(proposal.make || proposal.model) && (
            <Text size='xs' c='dimmed' lineClamp={1}>
              {[proposal.make, proposal.model].filter(Boolean).join(' · ')}
            </Text>
          )}
          {proposal.serialNumber && (
            <Text size='xs' c='dimmed'>
              Serial {proposal.serialNumber}
            </Text>
          )}
          <Group gap='xs' mt={6}>
            <Badge size='xs' variant='light' color='yellow'>
              {proposal.files.toLocaleString()} file{proposal.files === 1 ? '' : 's'}
            </Badge>
            {proposal.existingName && (
              <Badge size='xs' variant='light' color='gray'>
                registered as {proposal.existingName}, but unmatchable
              </Badge>
            )}
          </Group>
        </Box>
        {
          /* Full width and at the foot of the card, so a long camera name cannot
            squeeze the text beside it and every card is the same shape. */
        }
        {proposal.existingPath
          ? canAdopt && (
            <Button size='compact-sm' variant='light' fullWidth leftSection={<TablerIcon name='link' size={14} />} onClick={onAdopt} loading={busy}>
              Add fingerprint
            </Button>
          )
          : (
            <Button size='compact-sm' variant='light' fullWidth leftSection={<TablerIcon name='plus' size={14} />} onClick={onRegister}>
              Register
            </Button>
          )}
      </Stack>
    </Card>
  );
}

type UnregisteredCamerasProps = {
  scan: ScanResult | null;
  scanning: boolean;
  scanError: string | null;
  runScan: () => Promise<void>;
  adopt: (proposal: CameraProposal) => Promise<number>;
};

/** The cameras the archive's pictures name and nothing is registered for, each with what to do about it. */
export function UnregisteredCameras({ scan, scanning, scanError, runScan, adopt }: UnregisteredCamerasProps) {
  const access = useAccessIds();
  const [adopting, setAdopting] = useState<string | null>(null);
  const [adopted, setAdopted] = useState<{ message: string; failed?: boolean } | null>(null);

  const adoptProposal = async (proposal: CameraProposal, key: string) => {
    try {
      setAdopting(key);
      setAdopted(null);
      const linked = await adopt(proposal);
      setAdopted({
        message: linked > 0
          ? `Linked ${linked.toLocaleString()} file${linked === 1 ? '' : 's'} to ${proposal.existingName}.`
          : `${proposal.existingName} now carries the fingerprint, but no unclaimed files matched it.`,
      });
    } catch (err) {
      setAdopted({ message: `Could not add the fingerprint to ${proposal.existingName}: ${err instanceof Error ? err.message : String(err)}`, failed: true });
    } finally {
      setAdopting(null);
    }
  };

  return (
    <Stack gap='sm'>
      <Group justify='space-between' wrap='nowrap' align='flex-start'>
        <Text size='sm' c='dimmed' style={{ maxWidth: '68ch' }}>
          Cameras found in the indexed media that match nothing in the registry. Registering one lets its photos be linked to it, and its timezone and owners apply. Adding a
          fingerprint to a camera that already exists also goes and links the files it identifies.
        </Text>
        <Button
          size='compact-sm'
          variant='light'
          leftSection={<TablerIcon name='radar' size={14} />}
          loading={scanning}
          onClick={() => void runScan()}
          style={{ flexShrink: 0 }}
        >
          Rescan
        </Button>
      </Group>

      {scanError && (
        <Alert icon={<TablerIcon name='alert-circle' size={16} />} color='red'>
          {scanError}
        </Alert>
      )}

      {adopted && (
        <Alert
          color={adopted.failed ? 'red' : 'marine'}
          variant='light'
          icon={adopted.failed ? <TablerIcon name='alert-circle' size={16} /> : undefined}
          withCloseButton
          onClose={() => setAdopted(null)}
        >
          {adopted.message}
        </Alert>
      )}

      {scanning && !scan && <PageLoader />}

      {scan && scan.proposals.length > 0 && (
        // Two columns, down to phones — but never a card narrower than its action button,
        // which on a 320px screen means one.
        <Box
          style={{
            display: 'grid',
            gap: 'var(--mantine-spacing-sm)',
            gridTemplateColumns: 'repeat(auto-fill, minmax(max(150px, calc((100% - var(--mantine-spacing-sm)) / 2)), 1fr))',
          }}
        >
          {scan.proposals.map((proposal) => {
            const key = proposal.serialNumber ?? `${proposal.make}|${proposal.model}`;
            return (
              <ProposalCard
                key={key}
                proposal={proposal}
                busy={adopting === key}
                canAdopt={!proposal.existingOwnership || canWrite(proposal.existingOwnership, access)}
                onRegister={() => openDialog(registerRoute(proposal))}
                onAdopt={() => void adoptProposal(proposal, key)}
              />
            );
          })}
        </Box>
      )}

      {scan && scan.proposals.length === 0 && (
        <Box ta='center' py='xl'>
          <Group gap='xs' justify='center'>
            <TablerIcon name='camera' size={16} />
            <Text c='dimmed'>
              Every camera the media names is registered ({scan.matched.toLocaleString()} files matched).
            </Text>
          </Group>
        </Box>
      )}

      {scan?.truncated && (
        <Text size='xs' c='dimmed'>
          Only the most-used cameras are listed; there are more.
        </Text>
      )}
    </Stack>
  );
}
