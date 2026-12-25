// What each shortcut of the registry (lib/shortcuts.ts) does. The local ones are handled where they
// apply (the tree, the stage, the divider) and are not here.

import { NARROW_QUERY } from '../hooks/useMediaQuery.ts';
import type { ShortcutId } from '../lib/shortcuts.ts';
import { goToNextUnviewed, stepStory, switchToNext } from '../stores/navigation.ts';
import { setShortcutsOpen, togglePalette } from '../stores/overlays.ts';
import { askComment, askReject } from '../stores/reviewDialogs.ts';
import { markViewed } from '../stores/viewed.ts';
import { getModel, viewerStore } from '../stores/viewer.ts';
import { viewport } from '../stores/viewport.ts';
import {
  MODES,
  setA11yOpen,
  setDiff,
  setFlash,
  setFocusDiff,
  setListOpen,
  setLive,
  setMode,
  showBefore,
  toggleSidebar,
} from '../stores/viewSwitches.ts';

type GlobalShortcutId = Exclude<ShortcutId, 'escape' | 'tree' | 'pan' | 'space'>;

/** On a phone the search is in the drawer: it opens first, and the field takes the focus once it can. */
const focusSearch = (): void => {
  if (matchMedia(NARROW_QUERY).matches && !viewerStore.get().isListOpen) setListOpen(true);
  requestAnimationFrame(() => document.getElementById('search')?.focus());
};

export const SHORTCUT_ACTIONS = {
  palette: togglePalette,
  shortcuts: () => setShortcutsOpen(true),
  search: focusSearch,
  next: () => stepStory(1),
  prev: () => stepStory(-1),
  nextOpen: goToNextUnviewed,
  theme: () => switchToNext('theme'),
  device: () => switchToNext('device'),
  mode2up: () => setMode(MODES[0].id),
  mode1up: () => setMode(MODES[1].id),
  modeSwipe: () => setMode(MODES[2].id),
  modeOverlay: () => setMode(MODES[3].id),
  diff: () => setDiff(!viewerStore.get().isDiffOn),
  focusDiff: () => setFocusDiff(!viewerStore.get().isFocusDiffOn),
  flash: () => setFlash(!viewerStore.get().isFlashOn),
  before: showBefore,
  zoomIn: () => viewport.stepZoom(1),
  zoomOut: () => viewport.stepZoom(-1),
  actualSize: viewport.showActualSize,
  a11y: () => setA11yOpen(!viewerStore.get().isA11yOpen),
  live: () => {
    if (getModel().meta.live) setLive(!viewerStore.get().isLiveOn);
  },
  sidebar: toggleSidebar,
  viewed: markViewed,
  reject: () => askReject(),
  comment: () => askComment(),
} as const satisfies Record<GlobalShortcutId, () => void>;

export const isGlobalShortcut = (id: ShortcutId): id is GlobalShortcutId => id in SHORTCUT_ACTIONS;
