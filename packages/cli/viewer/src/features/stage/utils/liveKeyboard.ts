// The keyboard and the live stories. A live story is an iframe of another origin: once it has the
// focus, every key goes to it, and the page's shortcuts are dead without a sign of it. The page gets
// the keyboard back when the story has no use for it, which the script the CLI puts into the story's
// page tells (packages/cli/src/live-frame.ts): after Escape, or when the pointer leaves the story,
// unless a text field, a menu or the like is in use. A story that takes the focus by itself as it
// loads loses it at once. While a story does have the keyboard, the stage says so
// (components/KeyboardNotice.tsx), which also covers a story whose page does not run the script.
import { setKeyboardInStory } from '../../../stores/overlays.ts';

const getFocusedStory = (): HTMLIFrameElement | null => {
  const active = document.activeElement;
  return active instanceof HTMLIFrameElement && active.matches('.stage iframe.live') ? active : null;
};
export const syncLiveKeyboard = (): void => setKeyboardInStory(!!getFocusedStory());

/** What had the focus on the page last: a story that took it by itself gives it back there. */
let lastFocused: HTMLElement | null = null;

/** Take the keyboard back from the story that has it. */
export const takeKeyboardBack = ({ restore }: { restore?: HTMLElement | null } = {}): void => {
  if (restore?.isConnected) restore.focus({ preventScroll: true });
  // NOTE: the browser's focus can still be in the frame's window: the page's own takes the keys.
  if (getFocusedStory()) {
    getFocusedStory()?.blur();
    window.focus();
  }
  syncLiveKeyboard();
};

/** A Tab just pressed on the page can be what moved the focus into the story. */
const TAB_MS = 500;
/** A story that takes the focus again each time it loses it keeps it in the end: the notice says so. */
const MAX_TAKEN_BACK = 5;

type StoryMessage = { type: 'focus'; isOwn: boolean } | { type: 'release' };
const readMessage = (data: unknown): StoryMessage | null => {
  const message = typeof data === 'object' && data && 'storydiff' in data ? data.storydiff : null;
  if (typeof message !== 'object' || !message || !('type' in message)) return null;
  if (message.type === 'release') return { type: 'release' };
  return message.type === 'focus' ? { type: 'focus', isOwn: 'isOwn' in message && message.isOwn === true } : null;
};

export const listenToLiveKeyboard = (): (() => void) => {
  let tabbedAt = -Infinity;
  const takenBack = new WeakMap<HTMLIFrameElement, number>();

  const handleKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Tab') tabbedAt = performance.now();
  };
  const handleFocusIn = (event: FocusEvent): void => {
    if (event.target instanceof HTMLElement && !(event.target instanceof HTMLIFrameElement)) lastFocused = event.target;
    syncLiveKeyboard();
  };
  const handleFocusOut = (): void => {
    // NOTE: focus that went nowhere (a click on the page) is not to be given back. Where it went shows a moment later.
    setTimeout(() => {
      if (document.activeElement === document.body && document.hasFocus()) lastFocused = null;
    });
  };
  const handleMessage = (event: MessageEvent<unknown>): void => {
    const frame = getFocusedStory();
    const message = readMessage(event.data);
    if (!message || !frame || event.source !== frame.contentWindow) return;
    if (message.type === 'release') return takeKeyboardBack();
    syncLiveKeyboard();
    const count = takenBack.get(frame) ?? 0;
    if (!message.isOwn || performance.now() - tabbedAt < TAB_MS || count >= MAX_TAKEN_BACK) return;
    takenBack.set(frame, count + 1);
    takeKeyboardBack({ restore: lastFocused });
  };

  window.addEventListener('keydown', handleKeyDown, true);
  document.addEventListener('focusin', handleFocusIn);
  document.addEventListener('focusout', handleFocusOut);
  // NOTE: the window loses the focus to a frame in it too (not in every browser: the story's message covers that).
  window.addEventListener('blur', syncLiveKeyboard);
  window.addEventListener('focus', syncLiveKeyboard);
  window.addEventListener('message', handleMessage);
  return () => {
    window.removeEventListener('keydown', handleKeyDown, true);
    document.removeEventListener('focusin', handleFocusIn);
    document.removeEventListener('focusout', handleFocusOut);
    window.removeEventListener('blur', syncLiveKeyboard);
    window.removeEventListener('focus', syncLiveKeyboard);
    window.removeEventListener('message', handleMessage);
  };
};
