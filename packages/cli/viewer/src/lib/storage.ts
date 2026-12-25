// What the viewer keeps in this browser, under the keys every version of the report has used
// (storydiff-viewed, storydiff-theme, storydiff-device, storydiff-a11y, storydiff-diff, storydiff-live,
// storydiff-hue), so that marks and settings survive an update. The collapsed folders are kept
// per Storybook (storydiff-collapsed:<repository or a hash of its folders>); a report reads its own
// from the older storydiff-collapsed, shared by all, until it has a list of its own.
const PREFIX = 'storydiff-';

export const getStored = (key: string): string | null => {
  try {
    return localStorage.getItem(`${PREFIX}${key}`);
  } catch {
    // NOTE: storage can be blocked for local files.
    return null;
  }
};

/** Returns false when the browser does not let the page save. */
export const setStored = (key: string, value: string): boolean => {
  try {
    localStorage.setItem(`${PREFIX}${key}`, value);
    return true;
  } catch {
    return false;
  }
};

/** A stored JSON list as a set; empty when it is missing or unreadable. */
export const getStoredSet = (key: string): Set<string> => {
  try {
    const value: unknown = JSON.parse(getStored(key) || '[]');
    return new Set(Array.isArray(value) ? value.map(String) : []);
  } catch {
    return new Set();
  }
};

/** Change a stored list from what is stored now (another tab may have changed it since this page read it), or
 *  from `fallback` when nothing is; newest last, and only the last `keep`. Returns the list and whether it was
 *  saved. */
export const updateStoredSet = (
  key: string,
  { fallback, keep, update }: { fallback: ReadonlySet<string>; keep: number; update: (list: Set<string>) => void },
): { list: Set<string>; isSaved: boolean } => {
  const list = getStored(key) === null ? new Set(fallback) : getStoredSet(key);
  update(list);
  const kept = [...list].slice(-keep);
  return { list: new Set(kept), isSaved: setStored(key, JSON.stringify(kept)) };
};

/** The key of a `storage` event, as the viewer names it (without the prefix); null for another page's key. */
export const getStoredKey = (event: StorageEvent): string | null => (event.key?.startsWith(PREFIX) ? event.key.slice(PREFIX.length) : null);
