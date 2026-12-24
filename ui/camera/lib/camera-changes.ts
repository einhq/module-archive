import { shq } from '@ein/ui/lib';

/** The settings a camera carries, and the only fields the form writes. */
export type CameraFields = {
  name: string;
  make: string;
  model: string;
  serial: string;
  timezone: string;
  description: string;
  digitizer: boolean;
  quicktimeUtc: boolean;
  /** For a camera linking a device with a stream: what opens a clip of it, and how many days clips are kept; empty for the default. */
  clips: string;
  clipDays: string;
  /**
   * How far its clock ran ahead (`+23h 2m`), and from which date (`YYYY-MM-DD`, empty for all its
   * pictures): the latest of its `configuration` log's clock offsets, empty when it has none.
   * Saving a change adds a setting rather than replacing this one.
   */
  clockOffset: string;
  clockFrom: string;
};

/** A camera nothing is said of yet. */
export const EMPTY: CameraFields = {
  name: '',
  make: '',
  model: '',
  serial: '',
  timezone: '',
  description: '',
  digitizer: false,
  quicktimeUtc: false,
  clips: '',
  clipDays: '',
  clockOffset: '',
  clockFrom: '',
};

/** Flag name for each field, as `camera-update` spells it. */
type TextCameraField = Exclude<keyof CameraFields, 'digitizer' | 'quicktimeUtc' | 'clockOffset' | 'clockFrom'>;
const FLAGS: Record<TextCameraField, string> = {
  name: 'name',
  make: 'make',
  model: 'model',
  serial: 'serial',
  timezone: 'timezone',
  description: 'description',
  clips: 'clips',
  clipDays: 'clip-days',
};

/** The flags of the `camera-update` that takes a camera from `current` to `fields`; none when nothing changed. */
export const cameraChanges = (current: CameraFields, fields: CameraFields): string[] => {
  // Only what actually changed, and an emptied field is a *clear* rather than
  // an empty string: `attrs -s serialNumber=` would leave the camera carrying
  // a serial that matches nothing, and `camera-match` compares by equality.
  const parts: string[] = [];
  for (const key of Object.keys(FLAGS) as TextCameraField[]) {
    const next = fields[key].trim();
    if (next === (current[key] ?? '').trim()) continue;
    parts.push(next === '' ? `--clear ${FLAGS[key]}` : `--${FLAGS[key]} ${shq(next)}`);
  }
  if (fields.digitizer !== current.digitizer) {
    parts.push(fields.digitizer ? '--digitizer' : '--clear digitizer');
  }
  if (fields.quicktimeUtc !== current.quicktimeUtc) {
    parts.push(fields.quicktimeUtc ? '--quicktime-utc' : '--clear quicktime-utc');
  }
  // A clock offset is a setting from a date, added to the ones before it; emptied, the clock was
  // right from that date. Joined with `=`, since the offset may be negative.
  const clockOffset = fields.clockOffset.trim();
  const clockFrom = fields.clockFrom.trim();
  if (clockOffset !== current.clockOffset || clockFrom !== current.clockFrom) {
    parts.push(`--clock-offset=${shq(clockOffset || '0')}`);
    if (clockFrom) parts.push(`--clock-from=${shq(clockFrom)}`);
  }
  return parts;
};
