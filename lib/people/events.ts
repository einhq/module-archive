/**
 * Events as files. An event is a `file` node on the `db` storage tier under
 * `<owner>/events/<name>` whose content is the event body (markdown). Metadata
 * lives in attrs {name, eventType, date, dateQualifier, citations, legacy}; geo lives in a child
 * `position` node, not an attr, and the person who wrote the text, when one is
 * named, is a child `writer` softlink to them.
 *
 * Shared by person-add-event and the legacy import bins. Imported via the
 * `@archive/people/events` alias (bins are copied to /tmp and cannot use relative
 * imports, but the import map resolves the alias to this file).
 */
import type { Command } from '@ein/client';
import { uniqueSlug } from '@archive/people/person';
import { hyphenSlug } from '@archive/people/slug';
import { type DateQualifier, EVENT_QUALIFIER_ATTR, QUALIFIER_ATTRS } from '@archive/people/date-qualifier';
import type { EventCitation } from '@archive/timeline/api';

// Concrete vfs/access types derived from the Command surface (no core imports).
type Vfs = Command['sys']['vfs'];
type Access = Command['access'];
/** Create-time props (ownership/mode/acl/birthtime), as accepted by vfs.create. */
type CreateProps = NonNullable<Parameters<Vfs['create']>[4]>['props'];

const NODE_TYPE_FILE = 'file';
/** Event bodies live on the db storage tier (PostgreSQL LOB). */
const DB_TIER = 'db';
const EVENT_MIMETYPE = 'text/markdown';

export type EventType = 'birth' | 'death' | 'marriage' | 'engagement' | 'generic';

export const EVENTS_DIR = 'events';

/** The event file's child softlink to the person who wrote its text. */
const WRITER_LINK = 'writer';

/** The event attr that says where the event was read, as `EventCitation`s. */
export const CITATIONS_ATTR = 'citations';

const optionalText = (value: unknown): string | undefined => typeof value === 'string' && value.trim() ? value.trim() : undefined;

/** An event's citations as its attrs hold them; anything that is not one is left out. */
export const readCitations = (attrs: Record<string, unknown>): EventCitation[] => {
  const value = attrs[CITATIONS_ATTR];
  if (!Array.isArray(value)) return [];
  return value.flatMap((item): EventCitation[] => {
    const title = optionalText(item?.title);
    if (!title) return [];
    const page = optionalText(item.page);
    const note = optionalText(item.note);
    return [{ title, ...(page ? { page } : {}), ...(note ? { note } : {}) }];
  });
};

/** `have` with those of `add` it lacks (the same title, page and note), or undefined when it lacks none. */
export const withCitations = (have: EventCitation[], add: EventCitation[]): EventCitation[] | undefined => {
  const key = (c: EventCitation) => JSON.stringify([c.title, c.page ?? '', c.note ?? '']);
  const known = new Set(have.map(key));
  const fresh = add.filter((c) => !known.has(key(c)) && known.add(key(c)));
  return fresh.length ? [...have, ...fresh] : undefined;
};

/** The person attr a dated birth or death event is mirrored onto. */
export const LIFE_ATTRS: Partial<Record<string, 'born' | 'died'>> = { birth: 'born', death: 'died' };

type LatLng = { lat: number; lng: number };

type EventSpec = {
  /** display name (attrs.name); defaults to the node slug */
  displayName?: string;
  eventType?: string;
  /** ISO date YYYY[-MM[-DD]] */
  date?: string;
  /** how sure `date` is; absent when it is what happened */
  dateQualifier?: DateQualifier;
  /** markdown body -> file content */
  body?: string;
  /** where the event was read -> attrs.citations */
  citations?: EventCitation[];
  /** geo -> child position node */
  latlng?: LatLng;
  /** path of the person who wrote the text -> child `writer` softlink */
  writer?: string;
  legacy?: unknown;
  /** ownership props (uid/gid/mode/acl/birthtime) for created nodes */
  props?: CreateProps;
};

const enc = new TextEncoder();

/**
 * A name for a new event under `<owner>/events/`, made of its type and date:
 * `marriage-1972-05-20`, `event-1998-06` for a generic one, `birth` with no date.
 * Numbered (`-2`, `-3`, …) when the owner already has one by that name, so a new
 * event never lands on an existing one.
 */
export const newEventName = async (
  vfs: Vfs,
  access: Access,
  ownerPath: string,
  eventType: string | undefined,
  date: string | undefined,
): Promise<string> => {
  const kind = (eventType && eventType !== 'generic' && hyphenSlug(eventType)) || 'event';
  const day = date ? /^\d{4}(-\d{2}){0,2}/.exec(date)?.[0] : undefined;
  return await uniqueSlug(vfs, access, `${ownerPath}/${EVENTS_DIR}`, day ? `${kind}-${day}` : kind);
};

const clean = <T extends Record<string, unknown>>(obj: T): Record<string, unknown> => {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    out[k] = v;
  }
  return out;
};

const writeAll = async (vfs: Vfs, access: Access, path: string, bytes: Uint8Array): Promise<void> => {
  const handle = await vfs.open(access, path, { mode: 'w' });
  try {
    await handle.write(bytes);
  } finally {
    await handle.close();
  }
};

/**
 * Create or update an event file under `<owner>/events/<name>`. Body becomes the
 * file content; latlng (when present) becomes a child `position` node, and writer
 * (when present) a child `writer` link, replacing the one there. Existing events
 * have their attrs/body updated in place.
 */
export const createEvent = async (
  vfs: Vfs,
  access: Access,
  ownerPath: string,
  name: string,
  spec: EventSpec,
): Promise<void> => {
  await vfs.ensure(access, 'directory', ownerPath, EVENTS_DIR, {
    props: spec.props,
  });

  const eventsDir = `${ownerPath}/${EVENTS_DIR}`;
  const path = `${eventsDir}/${name}`;
  const bytes = enc.encode(spec.body ?? '');
  const attrs = clean({
    name: spec.displayName ?? name,
    eventType: spec.eventType ?? 'generic',
    date: spec.date,
    [EVENT_QUALIFIER_ATTR]: spec.dateQualifier,
    [CITATIONS_ATTR]: spec.citations?.length ? spec.citations : undefined,
    mimetype: EVENT_MIMETYPE,
    size: bytes.length,
    legacy: spec.legacy,
  });

  if (await vfs.exists(access, path)) {
    // tier is immutable and set at creation, so it is not sent on update.
    await vfs.update(access, path, { attrs: { ...attrs, [EVENT_QUALIFIER_ATTR]: spec.dateQualifier ?? null } });
  } else {
    await vfs.create(access, NODE_TYPE_FILE, eventsDir, name, { props: { ...spec.props, tier: DB_TIER }, attrs });
  }
  await writeAll(vfs, access, path, bytes);

  if (spec.latlng) {
    await vfs.ensure(access, 'position', path, 'position', { props: spec.props });
    await writeAll(vfs, access, `${path}/position`, enc.encode(JSON.stringify(spec.latlng)));
  }

  if (spec.writer) {
    const linkPath = `${path}/${WRITER_LINK}`;
    if (await vfs.exists(access, linkPath, { follow: false })) await vfs.unlink(access, linkPath, path, { follow: false });
    await vfs.create(access, 'softlink', path, WRITER_LINK, { props: { uid: access.uid, gid: access.gid, mode: 0o777, softlink: spec.writer } });
  }
};

/**
 * Set the person's `born` / `died` from a dated birth or death event, and its
 * qualifier from `qualifier` (cleared without one); the timeline, search and the
 * profile read the attrs, not the event. `fillOnly` leaves an attr that is already
 * set alone. Anything other than a dated birth or death on a person is ignored.
 */
export const mirrorLifeDate = async (
  vfs: Vfs,
  access: Access,
  ownerPath: string,
  eventType: string | undefined,
  date: string | undefined,
  fillOnly = false,
  qualifier?: DateQualifier,
): Promise<void> => {
  const lifeAttr = eventType ? LIFE_ATTRS[eventType] : undefined;
  if (!lifeAttr || !date) return;
  const node = await vfs.get(access, ownerPath);
  if (node.type !== 'person') return;
  if (fillOnly && (node.attrs as Record<string, unknown>)[lifeAttr]) return;
  await vfs.update(access, ownerPath, { attrs: { [lifeAttr]: date, [QUALIFIER_ATTRS[lifeAttr]]: qualifier ?? null } });
};
