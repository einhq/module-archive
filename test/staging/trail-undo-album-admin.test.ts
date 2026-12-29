/** What `trail-undo-album.test.ts` tests, undone by an administrator: everything is the member's again, not the administrator's. */
import { undoEachWay } from './trail-fixture.ts';

Deno.test({ name: 'an album a filing made, undone by an administrator', sanitizeResources: false, sanitizeOps: false }, (t) => undoEachWay(t, 'an administrator'));
