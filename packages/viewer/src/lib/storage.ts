// What the viewer keeps in this browser, under the keys every version of the report has used
// (storydiff-viewed, storydiff-theme, storydiff-a11y, storydiff-diff, storydiff-live,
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
