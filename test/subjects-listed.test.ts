/**
 * Who is in a photo is answered only to who may list the photo's `people/`: the photos found for a
 * person leave out one the caller may read whose `people/` they may only pass through.
 */

import { LOCATIONS_ROOT, PEOPLE_ROOT } from '@archive/paths';
import { subjectMediaIds } from '@archive/subjects';
import type { Command } from '@ein/client';
import { ADMIN_ACCESS, createTestVfs } from '@ein/testing';
import { assertEquals } from '@std/assert';
import { dirname } from '@std/path';

Deno.test('a photo is found by its people only where they may be listed', async () => {
  const { vfs, dispose } = await createTestVfs();
  try {
    const make = async (type: string, path: string, props: Record<string, unknown> = {}) => {
      const parent = dirname(path);
      if (!(await vfs.exists(ADMIN_ACCESS, parent))) await make('directory', parent);
      return await vfs.create(ADMIN_ACCESS, type, parent, path.slice(parent.length).replace('/', ''), { props: { mode: 0o755, ...props } });
    };
    const anna = `${PEOPLE_ROOT}/anna`, beach = `${LOCATIONS_ROOT}/beach`;
    const person = await make('person', anna);
    const location = await make('location', beach);
    const open = await make('file', '/media/open.jpg');
    const closed = await make('file', '/media/closed.jpg');
    await make('directory', '/media/closed.jpg/people', { mode: 0o711 });
    for (const photo of ['open', 'closed']) {
      await make('softlink', `/media/${photo}.jpg/people/anna`, { mode: 0o777, softlink: anna });
      await make('softlink', `/media/${photo}.jpg/location`, { mode: 0o777, softlink: beach });
    }

    const found = async (access: Command['access'], kind: 'person' | 'location', path: string, id: string) =>
      [...(await subjectMediaIds({ sys: { vfs }, access, env: {} } as unknown as Command, kind, { path, id })).ids].sort();
    const bo = { uid: 2002, gid: 2002, gids: [2002] };
    assertEquals(await found(ADMIN_ACCESS, 'person', anna, person.id), [open.id, closed.id].sort());
    assertEquals(await found(bo, 'person', anna, person.id), [open.id]);
    // A photo's own links are told to whoever may read the photo.
    assertEquals(await found(bo, 'location', beach, location.id), [open.id, closed.id].sort());
  } finally {
    await dispose();
  }
});
