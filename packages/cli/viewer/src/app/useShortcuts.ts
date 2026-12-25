// The page's keyboard shortcuts: one handler, driven by the registry (lib/shortcuts.ts).
// While a dialog or a menu is open, or the review is over, the page's own keys wait (⌘K excepted).
// A key a component handled itself is left alone (lib/keyEvents.ts). A key held down repeats
// only what can go on (the next story, the zoom): held, the others act once.

import { useEffect } from 'react';

import { isKeyConsumed, isKeyUsed, isTyping } from '../lib/keyEvents.ts';
import { matchShortcut, type ShortcutId } from '../lib/shortcuts.ts';
import { isOverlayOpen } from '../stores/overlays.ts';
import { isReviewOver } from '../stores/selectors.ts';
import { getModel, viewerStore, type ViewerState } from '../stores/viewer.ts';
import { viewport } from '../stores/viewport.ts';
import { hideBefore, setListOpen, toggleSidebar } from '../stores/viewSwitches.ts';
import { SHORTCUT_ACTIONS, isGlobalShortcut } from './shortcutActions.ts';

/** Escape: leave a field, else close the drawer, else show the story list again. */
const handleEscape = (target: EventTarget | null): void => {
  const state = viewerStore.get();
  if (isTyping(target) && target instanceof HTMLElement) target.blur();
  else if (state.isListOpen) setListOpen(false);
  else if (state.isSidebarHidden) toggleSidebar();
};

/** A box with a tab stop, so that the keyboard can scroll it (the discussion, the reviewers). */
const SCROLL_BOX = '[role="group"][tabindex]';
const isIn = (target: EventTarget | null, selector: string): boolean => target instanceof Element && !!target.closest(selector);

/** Up and Down on the opacity slider or in a scrolling box: they are then its, not the next and previous story. */
const isArrowForControl = ({ key, target }: KeyboardEvent): boolean =>
  (key === 'ArrowUp' || key === 'ArrowDown') && isIn(target, `input[type="range"], ${SCROLL_BOX}`);

/** What Space presses, toggles or scrolls when it has the focus: Space is then its, not the stage's. */
const SPACE_CONTROLS =
  'button, a, summary, select, [role="slider"], [role="treeitem"], [role="checkbox"], [role="radio"], [role="switch"], [role="option"], [role="tab"], [role="menuitem"], ' +
  SCROLL_BOX;

/** Space held over a rendered story lets the pointer drag it (the frames take the pointer otherwise). */
const isSpaceForStage = (event: KeyboardEvent): boolean =>
  event.key === ' ' && viewport.isRendered() && !isIn(event.target, SPACE_CONTROLS);

/** What a key held down does again and again; any other shortcut acts once. */
const REPEATING: ReadonlySet<ShortcutId> = new Set(['next', 'prev', 'nextOpen', 'zoomIn', 'zoomOut']);
/** A key, the same whatever Shift makes of it (the ? of / comes up as /). */
const getKeyId = (event: KeyboardEvent): string => event.code || event.key.toLowerCase();

/** A key the page leaves alone: over a dialog or a menu that is still open, after the review, with a modifier,
 *  or handled by a component. */
const isNotForPage = (event: KeyboardEvent, state: ViewerState): boolean =>
  isReviewOver(state) || isOverlayOpen(state) || event.metaKey || event.ctrlKey || event.altKey || isKeyConsumed(event);

const listenToShortcuts = (): (() => void) => {
  // NOTE: whether a dialog or menu was open when the key went down, before Radix closes it on Escape.
  let wasOverlayOpen = false;
  // The keys down whose shortcut ran once: what they repeat is no one's (not the field or the dialog
  // the shortcut opened: / repeated would type into the search, R into the reason).
  const heldKeys = new Set<string>();
  const handleCapture = (event: KeyboardEvent): void => {
    if (event.repeat && heldKeys.has(getKeyId(event))) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    heldKeys.delete(getKeyId(event)); // a first press: a Mac sends no keyup for a key let go while ⌘ is down
    wasOverlayOpen = isOverlayOpen();
  };
  const runOnce = (event: KeyboardEvent, action: () => void): void => {
    heldKeys.add(getKeyId(event));
    action();
  };

  const handleKeyDown = (event: KeyboardEvent): void => {
    const state = viewerStore.get();
    const offers = {
      isReview: !!state.review,
      canComment: state.review?.kind === 'comment',
      isLive: !!getModel().meta.live,
      hasDevices: getModel().devices.length > 1,
    };
    const id = matchShortcut(event, offers);
    if (id === 'palette') {
      event.preventDefault();
      // NOTE: not over another dialog: one at a time.
      if (state.isPaletteOpen || !isOverlayOpen(state)) runOnce(event, SHORTCUT_ACTIONS.palette);
      return;
    }
    if (wasOverlayOpen || isNotForPage(event, state)) return;
    if (event.key === 'Escape') {
      handleEscape(event.target);
      return;
    }
    if (isTyping(event.target) || isKeyUsed(event) || isArrowForControl(event)) return;
    if (isSpaceForStage(event)) {
      viewport.setSpaceHeld(true);
      event.preventDefault();
      return;
    }
    if (!id || !isGlobalShortcut(id)) return;
    event.preventDefault();
    if (REPEATING.has(id)) SHORTCUT_ACTIONS[id]();
    else if (!event.repeat) runOnce(event, SHORTCUT_ACTIONS[id]);
  };

  const handleKeyUpCapture = (event: KeyboardEvent): void => {
    heldKeys.delete(getKeyId(event));
  };
  const handleKeyUp = (event: KeyboardEvent): void => {
    if (event.key.toLowerCase() === 'b') hideBefore();
    if (event.key === ' ') viewport.setSpaceHeld(false);
  };
  // NOTE: a key let go in another window (after Alt-Tab or ⌘-Tab) never comes back up here.
  const handleBlur = (): void => {
    heldKeys.clear();
    viewport.setSpaceHeld(false);
    hideBefore();
  };

  window.addEventListener('keydown', handleCapture, true);
  window.addEventListener('keyup', handleKeyUpCapture, true);
  document.addEventListener('keydown', handleKeyDown);
  document.addEventListener('keyup', handleKeyUp);
  window.addEventListener('blur', handleBlur);
  return () => {
    window.removeEventListener('keydown', handleCapture, true);
    window.removeEventListener('keyup', handleKeyUpCapture, true);
    document.removeEventListener('keydown', handleKeyDown);
    document.removeEventListener('keyup', handleKeyUp);
    window.removeEventListener('blur', handleBlur);
  };
};

export const useShortcuts = (): void => useEffect(listenToShortcuts, []);
