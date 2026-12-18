/** The people last given a face or a name in the name box, newest first, kept on this device. */
const RECENT_KEY = 'ein.people.recent';
const RECENT_MAX = 12;

/** The ids of the people last named, newest first; none where storage is empty or unavailable. */
export const recentPersonIds = (): string[] => {
  try {
    const stored = JSON.parse(globalThis.localStorage?.getItem(RECENT_KEY) ?? '[]');
    return Array.isArray(stored) ? stored.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
};

/** Put a person first among the recent ones. */
export const rememberPerson = (id: string): void => {
  const ids = [id, ...recentPersonIds().filter((other) => other !== id)].slice(0, RECENT_MAX);
  try {
    globalThis.localStorage?.setItem(RECENT_KEY, JSON.stringify(ids));
  } catch {
    // Private mode or blocked storage: nothing is remembered.
  }
};
