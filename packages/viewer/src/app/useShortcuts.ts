// The page's keyboard shortcuts: one handler, driven by the registry (lib/shortcuts.ts).
// While a dialog or a menu is open, or the review is over, the page's own keys wait (⌘K excepted).
// A key a component handled itself is left alone (lib/keyEvents.ts).
import { useEffect } from 'react';
import { isKeyConsumed, isKeyUsed, isTyping } from '../lib/keyEvents.ts';
import { matchShortcut } from '../lib/shortcuts.ts';
import { getModel, hideBefore, isOverlayOpen, isReviewOver, setListOpen, toggleSidebar, viewerStore } from '../stores/viewer.ts';
import { viewport } from '../stores/viewport.ts';
import { SHORTCUT_ACTIONS, isGlobalShortcut } from './shortcutActions.ts';

/** Escape: leave a field, else close the drawer, else show the story list again. */
const handleEscape = (target: EventTarget | null): void => {
  const state = viewerStore.get();
  if (isTyping(target) && target instanceof HTMLElement) target.blur();
  else if (state.isListOpen) setListOpen(false);
  else if (state.isSidebarHidden) toggleSidebar();
};

/** What Space presses or toggles when it has the focus: Space is then its, not the stage's. */
const SPACE_CONTROLS =
  'button, a, summary, select, [role="slider"], [role="treeitem"], [role="checkbox"], [role="radio"], [role="switch"], [role="option"], [role="tab"], [role="menuitem"]';

/** Space held over a rendered story lets the pointer drag it (the frames take the pointer otherwise). */
const isSpaceForStage = (event: KeyboardEvent): boolean =>
  event.key === ' ' && viewport.isRendered() && !(event.target instanceof Element && event.target.closest(SPACE_CONTROLS));

export const useShortcuts = (): void => {
  useEffect(() => {
    // NOTE: whether a dialog or menu was open when the key went down, before Radix closes it on Escape.
    let wasOverlayOpen = false;
    const handleCapture = (): void => {
      wasOverlayOpen = isOverlayOpen();
    };

    const handleKeyDown = (event: KeyboardEvent): void => {
      const state = viewerStore.get();
      const offers = { isReview: !!state.review, isLive: !!getModel().meta.live };
      const id = matchShortcut(event, offers);
      if (id === 'palette') {
        event.preventDefault();
        // NOTE: not over another dialog: one at a time.
        if (state.isPaletteOpen || !isOverlayOpen(state)) SHORTCUT_ACTIONS.palette();
        return;
      }
      if (
        isReviewOver(state) ||
        wasOverlayOpen ||
        isOverlayOpen(state) ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        isKeyConsumed(event)
      )
        return;
      if (event.key === 'Escape') {
        handleEscape(event.target);
        return;
      }
      if (isTyping(event.target) || isKeyUsed(event)) return;
      if (isSpaceForStage(event)) {
        viewport.setSpaceHeld(true);
        event.preventDefault();
        return;
      }
      if (!id || !isGlobalShortcut(id)) return;
      event.preventDefault();
      SHORTCUT_ACTIONS[id]();
    };

    const handleKeyUp = (event: KeyboardEvent): void => {
      if (event.key.toLowerCase() === 'b') hideBefore();
      if (event.key === ' ') viewport.setSpaceHeld(false);
    };
    // NOTE: a key let go in another window (after Alt-Tab or ⌘-Tab) never comes back up here.
    const handleBlur = (): void => {
      viewport.setSpaceHeld(false);
      hideBefore();
    };

    window.addEventListener('keydown', handleCapture, true);
    document.addEventListener('keydown', handleKeyDown);
    document.addEventListener('keyup', handleKeyUp);
    window.addEventListener('blur', handleBlur);
    return () => {
      window.removeEventListener('keydown', handleCapture, true);
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('blur', handleBlur);
    };
  }, []);
};
