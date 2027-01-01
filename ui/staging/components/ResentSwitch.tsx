import type { StagingCategoryInfo } from '@archive/staging/api';
import { shq } from '@ein/ui/lib';
import { execCommand, notify } from '@ein/ui/signals';
import { Switch } from '@mantine/core';
import { useState } from 'react';
import { refreshStagingStatus } from '../hooks/useStagingStatus.ts';

/** Whether photos sent to `category` again are taken away by themselves (`staging category --resent`). */
export function ResentSwitch({ category }: { category: StagingCategoryInfo }) {
  const [busy, setBusy] = useState(false);

  const choose = async (remove: boolean) => {
    setBusy(true);
    try {
      await execCommand(`staging category ${shq(category.name)} --resent ${remove ? 'remove' : 'keep'}`);
      refreshStagingStatus();
    } catch (error) {
      notify({ message: error instanceof Error ? error.message : String(error), color: 'red' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Switch
      label='Remove photos sent again'
      description='A phone that was reset sends everything once more. What EiN has, or you discarded, goes to the trash by itself. Done shows it, and can undo it.'
      checked={category.settings.resent === 'remove'}
      disabled={busy}
      onChange={(event) => void choose(event.currentTarget.checked)}
    />
  );
}
