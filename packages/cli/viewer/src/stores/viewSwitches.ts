// How the open story is shown: the compare mode, the layers over it, the panels beside it.

import type { ShortcutId } from '../lib/shortcuts.ts';
import { setStored } from '../lib/storage.ts';
import { clearA11yFocus } from './a11yFocus.ts';
import { getCurrent, isDiffShown } from './selectors.ts';
import { getModel, viewerStore, type CompareMode, type Mode, type ViewerState } from './viewer.ts';
import { viewport } from './viewport.ts';

const { get, setState: set } = viewerStore;

export const MODES = [
  { id: '2up', label: '2 up', tip: 'Before and after side by side', shortcut: 'mode2up' },
  { id: '1up', label: '1 up', tip: 'Only the new version', shortcut: 'mode1up' },
  { id: 'swipe', label: 'Swipe', tip: 'Swipe between before and after', shortcut: 'modeSwipe' },
  { id: 'overlay', label: 'Overlay', tip: 'Overlay after on before', shortcut: 'modeOverlay' },
] as const satisfies readonly { id: CompareMode; label: string; tip: string; shortcut: ShortcutId }[];

export const isCompareMode = (value: string): value is CompareMode => MODES.some((m) => m.id === value);

export const setMode = (mode: CompareMode): void => {
  // NOTE: the mode already shown keeps its view (the panes stay; going back to the base view waits for none).
  if (getCurrent()?.status !== 'changed' || mode === get().mode) return;
  viewport.resetToBase();
  set({ mode, compareMode: mode, ...(MODES_WITH_BEFORE.includes(mode) ? {} : { isShowingBefore: false }) });
};

export const setDiff = (isOn: boolean): void => {
  if (!isDiffShown(get(), getCurrent())) return;
  setStored('diff', isOn ? '1' : '0');
  // NOTE: no highlight, nothing to blink.
  set({ isDiffOn: isOn, ...(isOn ? {} : { isFlashOn: false }) });
};
export const setFocusDiff = (isOn: boolean): void => {
  if (isDiffShown(get(), getCurrent())) set({ isFocusDiffOn: isOn });
};
export const setFlash = (isOn: boolean): void => {
  if (!isDiffShown(get(), getCurrent())) return;
  if (isOn && !get().isDiffOn) setDiff(true);
  set({ isFlashOn: isOn });
};
export const setA11yOpen = (isOn: boolean): void => {
  setStored('a11y', isOn ? '1' : '0');
  clearA11yFocus();
  set({ isA11yOpen: isOn });
};
export const setLive = (isOn: boolean): void => {
  if (!getModel().meta.live) return;
  setStored('live', isOn ? '1' : '0');
  set({ isLiveOn: isOn });
};
export const toggleSidebar = (): void => set({ isSidebarHidden: !get().isSidebarHidden });
export const setListOpen = (isOpen: boolean): void => set({ isListOpen: isOpen });
/** Bring the story list on screen: back in its column, or as the drawer on a phone. */
export const showList = (): void => set({ isSidebarHidden: false, isListOpen: true });
/** The modes that show the old version while B is held (2 up shows it beside the new one already). */
const MODES_WITH_BEFORE: readonly Mode[] = ['1up', 'swipe', 'overlay'];
export const hasBeforeToShow = (state: ViewerState): boolean => !!getCurrent(state) && MODES_WITH_BEFORE.includes(state.mode);
/** B held, or the button under the stage: the old version in place of the new one. */
export const showBefore = (): void => {
  if (hasBeforeToShow(get())) set({ isShowingBefore: true });
};
export const hideBefore = (): void => set({ isShowingBefore: false });
export const setOpacity = (opacity: number): void => set({ opacity });
