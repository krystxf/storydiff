// A rendered snapshot's frame is a document of its own: same origin, no script, but its events stay
// in it. A click there gives it the keyboard, so the page listens in it and passes on what is the
// page's: the keys (to the stage, as if it had the focus).
// NOTE: imperative DOM listeners on another document, added once its frame has loaded.

/** A text field inside the story: what is typed there stays there. (Its elements are of another window, so
 *  instanceof Element does not apply.) */
const isTypingIn = (target: EventTarget | null): boolean =>
  !!target &&
  'matches' in target &&
  typeof target.matches === 'function' &&
  target.matches('input:not([type="range"]), textarea, [contenteditable]:not([contenteditable="false"])');

/** Listen in a snapshot frame's document for what belongs to the page. */
export const listenInFrame = (frame: HTMLIFrameElement): void => {
  const doc = frame.contentDocument;
  const stage = frame.closest<HTMLElement>('.stage');
  if (!doc || !stage) return;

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
  doc.addEventListener('keydown', passKey);
  doc.addEventListener('keyup', passKey);
};
