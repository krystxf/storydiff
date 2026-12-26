// A rendered snapshot's frame is a document of its own: same origin, no script, but its events stay
// in it. A click there gives it the keyboard, so the page listens in it and passes on what is the
// page's: the keys (to the stage, as if it had the focus); Ctrl or ⌘ with the wheel (a trackpad's
// pinch), which zooms the story rather than the page; a finger, after which the frames let the
// next touches through to the stage; and that the reader is at work, whom review/api/latestReport.ts
// leaves on the page. And a snapshot is a picture of a story: its links and forms go nowhere (the
// sandbox lets a frame navigate itself, to any page).
// NOTE: imperative DOM listeners on another document, added once its frame has loaded.

import { IN_STORY, USES } from '../../../lib/uses.ts';
import { viewport } from '../../../stores/viewport.ts';

/** The story's elements are of another window, so instanceof Element does not apply. */
const isElement = (target: EventTarget | null): target is Element =>
  !!target && 'closest' in target && typeof target.closest === 'function';
/** Whether an element of the story matches a selector. */
const isMatching = (target: EventTarget | null, selector: string): boolean => isElement(target) && !!target.closest(selector);

/** A text field inside the story: what is typed there stays there. */
const isTypingIn = (target: EventTarget | null): boolean =>
  isMatching(target, 'input:not([type="range"]), textarea, [contenteditable]:not([contenteditable="false"])');

/** What would take the frame to another page: a link, a form's submit button, Enter in a form's field.
 *  (The sandbox already refuses to send a form, but says so in the console.) */
const LEAVING_CLICK = 'a[href], area[href], button:not([type]), button[type="submit"], input[type="submit"], input[type="image"]';
const stopLeavingClick = (event: MouseEvent): void => {
  if (isMatching(event.target, LEAVING_CLICK)) event.preventDefault();
};
const stopLeavingEnter = (event: KeyboardEvent): void => {
  if (event.key === 'Enter' && isMatching(event.target, 'form input')) event.preventDefault();
};

/** WebKit (Safari) runs no listener in a document that may not run scripts, also not one this page adds: there the
 *  frame would keep every key after a click in it, and its links would open in it. */
const canListenIn = (doc: Document): boolean => {
  let isHeard = false;
  const probe = 'storydiff-probe';
  const note = (): void => {
    isHeard = true;
  };
  doc.addEventListener(probe, note);
  doc.dispatchEvent(new Event(probe));
  doc.removeEventListener(probe, note);
  return isHeard;
};

/** Listen in a snapshot frame's document for what belongs to the page. */
export const listenInFrame = (frame: HTMLIFrameElement): void => {
  const doc = frame.contentDocument;
  const stage = frame.closest<HTMLElement>('.stage');
  if (!doc || !stage) return;
  if (!canListenIn(doc)) {
    // NOTE: the pointer and the keyboard then stay with the stage around it. A snapshot has nothing to operate.
    frame.inert = true;
    return;
  }

  const passKey = (event: KeyboardEvent): void => {
    if (isTypingIn(event.target)) return;
    const { key, code, location, repeat, ctrlKey, shiftKey, altKey, metaKey } = event;
    const copy = new KeyboardEvent(event.type, {
      key,
      code,
      location,
      repeat,
      ctrlKey,
      shiftKey,
      altKey,
      metaKey,
      bubbles: true,
      cancelable: true,
    });
    stage.dispatchEvent(copy);
    // NOTE: a key the page used (Space to drag, the arrows) does nothing more in the story.
    if (copy.defaultPrevented) event.preventDefault();
  };
  const passZoomWheel = (event: WheelEvent): void => {
    if (!event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    // NOTE: the frame is scaled with the story: a point in it is that far into its box on the page.
    const box = frame.getBoundingClientRect();
    const scale = box.width / (frame.offsetWidth || 1);
    const { deltaX, deltaY, deltaMode, ctrlKey, metaKey, shiftKey, altKey } = event;
    const [clientX, clientY] = [box.left + event.clientX * scale, box.top + event.clientY * scale];
    const init = { deltaX, deltaY, deltaMode, ctrlKey, metaKey, shiftKey, altKey, clientX, clientY, bubbles: true, cancelable: true };
    frame.dispatchEvent(new WheelEvent('wheel', init));
  };

  // NOTE: a finger on the story: from the next touch on, the frames let it through to the stage.
  const notePointer = (event: PointerEvent): void => viewport.notePointer(event.pointerType);

  const passUse = ({ type }: Event): void => void window.dispatchEvent(new Event(IN_STORY + type));
  for (const use of USES) doc.addEventListener(use, passUse, { capture: true, passive: true });
  doc.addEventListener('pointerdown', notePointer, true);
  doc.addEventListener('wheel', passZoomWheel, { passive: false });
  doc.addEventListener('keydown', passKey);
  doc.addEventListener('keyup', passKey);
  doc.addEventListener('click', stopLeavingClick, true);
  doc.addEventListener('keydown', stopLeavingEnter, true);
};
