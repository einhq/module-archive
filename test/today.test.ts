/** The archive's commands about today, no day named, take the day it is in EiN's time zone. */
import { PEOPLE_ROOT } from '@archive/paths';
import { assertEquals } from '@std/assert';
import { ADMIN_ACCESS, atClock, createTestContext, testInZone } from '@ein/testing';
import type { EventEntry } from '@ein/api';
import type { AnniversaryEntry } from '@archive/timeline/api';
import type { DayInHistory } from '@archive/media/api';

const testCtx = createTestContext({ modules: ['archive'], boot: true });

testInZone(import.meta.url, 'Europe/Stockholm', 'just past midnight the new day is today', async () => {
  const { vfs } = await testCtx.setup();
  const client = await testCtx.server.createShellClient();
  try {
    await client.execString(`mkdir -p ${PEOPLE_ROOT}`);
    for (const [slug, born] of [['tora', '1986-07-15'], ['sonja', '1991-07-14']]) {
      await vfs.create(ADMIN_ACCESS, 'person', PEOPLE_ROOT, slug, { props: { mode: 0o755 }, attrs: { name: slug, born } });
    }
    await atClock('2026-07-14T22:30:00Z', async () => {
      const only = '--days-ahead 0 --days-past 0';
      assertEquals((await client.execJson<EventEntry[]>(`events-anniversaries ${only}`)).map((entry) => entry.date), ['2026-07-15']);
      assertEquals((await client.execJson<AnniversaryEntry[]>(`anniversaries ${only}`)).map((entry) => entry.date), ['2026-07-15']);
      assertEquals((await client.execJson<DayInHistory>('dayinhistory')).monthDay, '07-15');
      // A birthday is in the timeline from its day on.
      const { entries } = await client.execJson<{ entries: { date: string }[] }>('timeline --kind birthday --birthdays all -l 200');
      assertEquals(entries[0].date, '2026-07-15');
      const birthdays = async (args = '') =>
        (await client.execJson<{ kinds: { kind: string; count: number }[] }>(`timeline-facets --birthdays all ${args}`)).kinds.find((each) => each.kind === 'birthday')?.count;
      assertEquals(await birthdays(), await birthdays('--today 2026-07-15'));
    });
  } finally {
    client.close();
    await testCtx.teardown();
  }
});
