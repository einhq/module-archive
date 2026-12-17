/** An event's title taken from its body, and the body a card shows beneath it without repeating that line. */

import { assertEquals } from '@std/assert';
import { bodyBeyondTitle, titleFromBody } from '@archive/people/event-title';

Deno.test('titleFromBody takes the first line as plain text', () => {
  assertEquals(titleFromBody('## Moved to **the coast**\nNear the sea'), 'Moved to the coast');
  assertEquals(titleFromBody('  \n'), undefined);
});

Deno.test('bodyBeyondTitle says the title line once', () => {
  // Titled by its first line: the line is left out beneath it.
  assertEquals(bodyBeyondTitle('Moved to the coast', 'Moved to the coast\nNear the sea'), 'Near the sea');
  assertEquals(bodyBeyondTitle('Moved to the coast', 'Moved to the coast'), undefined);
  // A name given apart from the body leaves the body whole.
  assertEquals(bodyBeyondTitle('Graduation', 'Moved to the coast'), 'Moved to the coast');
  // A title cut short keeps the line, where the rest of it is.
  const long = 'word '.repeat(30).trim();
  assertEquals(bodyBeyondTitle(titleFromBody(long)!, long), long);
});
