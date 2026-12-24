// Every keyboard shortcut of the viewer, once. The page's key handler (app/useShortcuts.ts) matches
// keys against it, the tooltips show its key chips, the command menu its hints, and the sheet that
// `?` opens lists it. What a shortcut does is bound by id in app/shortcutActions.ts.
export type ShortcutGroup = 'General' | 'Stories' | 'Compare' | 'View' | 'Review';
/** What a report offers: a review, one that takes comments (in a report of a pull request), live stories, several devices. */
export type Offers = { isReview: boolean; canComment: boolean; isLive: boolean; hasDevices: boolean };

export type Shortcut = {
  /** The KeyboardEvent.key values it answers to (letters in lower case). */
  keys: readonly string[];
  /** The keys as they are shown, one chip each. */
  display: readonly [string, ...string[]];
  /** What it does, for the sheet. */
  label: string;
  group: ShortcutGroup;
  /** With ⌘ on a Mac, Ctrl elsewhere. */
  hasMod?: boolean;
  /** Only in a report that offers this. */
  only?: keyof Offers;
  /** Listed in the sheet, but handled where it applies rather than by the page's key handler. */
  isLocal?: boolean;
};

export const SHORTCUTS = {
  palette: { keys: ['k'], display: ['K'], hasMod: true, label: 'Open or close the command menu', group: 'General' },
  shortcuts: { keys: ['?'], display: ['?'], label: 'Show the keyboard shortcuts', group: 'General' },
  search: { keys: ['/'], display: ['/'], label: 'Find a story', group: 'General' },
  escape: {
    keys: ['Escape'],
    display: ['esc'],
    label: 'Leave a field or an interactive story, close the list or show the list again',
    group: 'General',
    isLocal: true,
  },
  next: { keys: ['j', 'ArrowDown'], display: ['J', '↓'], label: 'Next story', group: 'Stories' },
  prev: { keys: ['k', 'ArrowUp'], display: ['K', '↑'], label: 'Previous story', group: 'Stories' },
  nextOpen: { keys: ['n'], display: ['N'], label: 'Next story not viewed (in a review: not decided)', group: 'Stories' },
  theme: { keys: ['t'], display: ['T'], label: 'The story in its next theme', group: 'Stories' },
  device: { keys: ['p'], display: ['P'], label: 'The story on the next phone', group: 'Stories', only: 'hasDevices' },
  tree: {
    keys: ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'],
    display: ['↑', '↓', '←', '→'],
    label: 'Move in the story list, open or close a folder (with the list focused)',
    group: 'Stories',
    isLocal: true,
  },
  mode2up: { keys: ['1'], display: ['1'], label: '2 up: before and after side by side', group: 'Compare' },
  mode1up: { keys: ['2'], display: ['2'], label: '1 up: only the new version', group: 'Compare' },
  modeSwipe: { keys: ['3'], display: ['3'], label: 'Swipe between before and after', group: 'Compare' },
  modeOverlay: { keys: ['4'], display: ['4'], label: 'Overlay after on before', group: 'Compare' },
  diff: { keys: ['d'], display: ['D'], label: 'Show or hide the changed pixels', group: 'Compare' },
  focusDiff: { keys: ['x'], display: ['X'], label: 'Focus on the changes', group: 'Compare' },
  flash: { keys: ['s'], display: ['S'], label: 'Flash the changes', group: 'Compare' },
  before: { keys: ['b'], display: ['B'], label: 'Hold to see the old version', group: 'Compare' },
  zoomIn: { keys: ['+', '='], display: ['+'], label: 'Zoom in', group: 'View' },
  zoomOut: { keys: ['-'], display: ['−'], label: 'Zoom out', group: 'View' },
  actualSize: { keys: ['0'], display: ['0'], label: 'Actual size', group: 'View' },
  pan: {
    keys: ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'],
    display: ['←', '→', '↑', '↓'],
    label: 'Scroll a zoomed story (with the story focused; Shift for a page)',
    group: 'View',
    isLocal: true,
  },
  space: { keys: [' '], display: ['Space'], label: 'Hold to drag an interactive story', group: 'View', isLocal: true },
  a11y: { keys: ['a'], display: ['A'], label: 'Show or hide the accessibility issues', group: 'View' },
  live: { keys: ['l'], display: ['L'], label: 'Interactive stories or static snapshots', group: 'View', only: 'isLive' },
  sidebar: { keys: ['f'], display: ['F'], label: 'Hide or show the story list', group: 'View' },
  viewed: { keys: ['v'], display: ['V'], label: 'Mark as viewed (in a review: approve the story)', group: 'Review' },
  reject: { keys: ['r'], display: ['R'], label: 'Reject the story', group: 'Review', only: 'isReview' },
  comment: { keys: ['c'], display: ['C'], label: 'Comment on the story', group: 'Review', only: 'canComment' },
} as const satisfies Record<string, Shortcut>;

export type ShortcutId = keyof typeof SHORTCUTS;
const isShortcutId = (id: string): id is ShortcutId => Object.hasOwn(SHORTCUTS, id);
const SHORTCUT_IDS = Object.keys(SHORTCUTS).filter(isShortcutId);
const getShortcut = (id: ShortcutId): Shortcut => SHORTCUTS[id];

/** The chips of a shortcut: "⌘ K" on a Mac, "Ctrl K" elsewhere. */
export const getShortcutKeys = (id: ShortcutId, { isMac }: { isMac: boolean }): string[] => {
  const shortcut = getShortcut(id);
  return shortcut.hasMod ? [isMac ? '⌘' : 'Ctrl', ...shortcut.display] : [...shortcut.display];
};
/** The hint the command menu shows next to a command: its first key. */
export const getShortcutHint = (id: ShortcutId): string => getShortcut(id).display[0];

const isOffered = (shortcut: Shortcut, offers: Offers): boolean => !shortcut.only || offers[shortcut.only];

export type KeyPress = Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey'>;

/** The shortcut the page's key handler runs for a key press, or null. */
export const matchShortcut = (press: KeyPress, offers: Offers): ShortcutId | null => {
  const key = press.key.length === 1 ? press.key.toLowerCase() : press.key;
  const hasMod = press.metaKey || press.ctrlKey;
  const found = SHORTCUT_IDS.find((id) => {
    const shortcut = getShortcut(id);
    const isSameMod = !!shortcut.hasMod === hasMod && (shortcut.hasMod || !press.altKey);
    return !shortcut.isLocal && isSameMod && isOffered(shortcut, offers) && shortcut.keys.includes(key);
  });
  return found ?? null;
};

const GROUP_ORDER = ['General', 'Stories', 'Compare', 'View', 'Review'] as const satisfies readonly ShortcutGroup[];

/** The sheet's sections, in order, with the shortcuts the report offers. */
export const getShortcutSheet = (offers: Offers): { group: ShortcutGroup; ids: ShortcutId[] }[] =>
  GROUP_ORDER.map((group) => ({
    group,
    ids: SHORTCUT_IDS.filter((id) => getShortcut(id).group === group && isOffered(getShortcut(id), offers)),
  })).filter(({ ids }) => ids.length > 0);
