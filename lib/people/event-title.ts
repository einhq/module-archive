/**
 * An event's title from its body, where it was given none: `person-add-event` names a new event
 * by it, the timeline tells such a title from a given one, and the event dialog keeps it in step
 * with a changed body. Pure, so the UI imports it too.
 */

/** The longest title `titleFromBody` takes from a body's first line. */
const TITLE_MAX = 80;

/** A line of Markdown as plain text: a heading's, quote's or list item's marker and the inline marks taken off, a link reduced to its text. */
const plainLine = (line: string): string =>
  line
    .replace(/^(#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+)+/, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__|~~|`)(.+?)\1/g, '$2')
    .replace(/(^|[^\w*])([*_])(\S(?:.*?\S)?)\2(?![\w*])/g, '$1$3')
    .trim();

/** A title for an event that was given none: its body's first line as plain text, cut at a word near TITLE_MAX. */
export const titleFromBody = (body: string | undefined): string | undefined => {
  const first = body?.trim().split('\n', 1)[0];
  const line = first ? plainLine(first) : undefined;
  if (!line) return undefined;
  return line.length <= TITLE_MAX ? line : `${line.slice(0, TITLE_MAX).replace(/\s+\S*$/, '')}…`;
};

/**
 * What a card shows beneath an event's title: its body, less the first line when the title is that
 * line (`titleFromBody`), so the line is said once. A title cut short leaves the line in the body,
 * where the rest of it is.
 */
export const bodyBeyondTitle = (title: string, body: string | undefined): string | undefined => {
  if (!body || title.endsWith('…') || titleFromBody(body) !== title) return body;
  return body.slice(body.indexOf('\n') + 1 || body.length).trim() || undefined;
};
