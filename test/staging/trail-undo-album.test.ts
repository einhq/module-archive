/**
 * A promote or a filing that made an album, undone by the member who made it, by the audit trail: the
 * inbox and its groups are as before and the album is gone, whether a group became the album or it was
 * made beside one, shared or hidden then or since, with the undo stopped after any of its writes and run again.
 */
import { undoEachWay } from './trail-fixture.ts';

Deno.test({ name: 'an album a filing made, undone by who made it', sanitizeResources: false, sanitizeOps: false }, (t) => undoEachWay(t, 'her'));
