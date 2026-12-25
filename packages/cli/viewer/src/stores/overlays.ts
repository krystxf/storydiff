// The command menu, the other menus and the shortcuts sheet: which is open, and what has the keyboard.

import type { Axis } from '../lib/model.ts';
import { isReviewOver } from './selectors.ts';
import { viewerStore, type ViewerState } from './viewer.ts';

const { get, setState: set } = viewerStore;

export const togglePalette = (): void => {
  const state = get();
  if (!isReviewOver(state)) set({ isPaletteOpen: !state.isPaletteOpen });
};
export const setPaletteOpen = (isOpen: boolean): void => set({ isPaletteOpen: isOpen });
export const setShortcutsOpen = (isOpen: boolean): void => set({ isShortcutsOpen: isOpen, ...(isOpen ? { isPaletteOpen: false } : {}) });
export const setOpenSwitch = (axis: Axis | null): void => set({ openSwitch: axis });
export const setKeyboardInStory = (isInStory: boolean): void => set({ isKeyboardInStory: isInStory });
/** A dialog or menu has the keyboard: the page's own shortcuts wait. */
export const isOverlayOpen = (state: ViewerState = get()): boolean =>
  state.isPaletteOpen ||
  !!state.rejectingKey ||
  state.isSubmitAskOpen ||
  state.isApproveAllAskOpen ||
  state.isCommentOpen ||
  state.isShortcutsOpen ||
  !!state.openSwitch;
