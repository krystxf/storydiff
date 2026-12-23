// What the CLI puts into a build's iframe.html as it serves it for the review: a story runs there live,
// in an iframe on another origin than the report's page.

/** The story's root at the page's top left, as in its snapshot. */
const STYLE = '<style id="storydiff-live">html,body{margin:0!important;padding:0!important}</style>';

/**
 * Which of the two has the keyboard. A frame of another origin keeps every key while it has the focus, and
 * the report's page can see neither the keys nor what they are typed into: only the story's own page can say
 * when it needs them no more. It says so with a message; the report decides (packages/cli/viewer, liveKeyboard.ts).
 * No key is ever passed on, so nothing typed in a story can approve one.
 *
 * - `focus`: the story's page took the focus; `isOwn` when nobody had clicked or typed in it (autofocus).
 * - `release`: Escape that the story did not use, or the pointer left the story while nothing in it waits
 *   for keys: not in a text field, a list, a menu or a dialog, nor with a button held (a drag).
 */
const SCRIPT = `<script id="storydiff-live-keyboard">(() => {
  if (parent === window) return;
  const tell = (message) => parent.postMessage({ storydiff: message }, '*');
  let isOperated = false;
  const noteUse = () => { isOperated = true; };
  addEventListener('pointerdown', noteUse, true);
  addEventListener('keydown', noteUse, true);
  addEventListener('focus', () => tell({ type: 'focus', isOwn: !isOperated }), true);
  addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || event.isComposing) return;
    // After the story's own handlers, whatever order they were added in.
    setTimeout(() => { if (!event.defaultPrevented) tell({ type: 'release' }); });
  });
  const PLAIN = 'body, html, a, button, summary, input:is([type="button"], [type="submit"], [type="reset"], [type="checkbox"], [type="radio"]), [role="button"], [role="link"], [role="checkbox"], [role="switch"]';
  const KEEPING = '[aria-expanded="true"], [contenteditable]:not([contenteditable="false"]), dialog, [role="dialog"], [role="alertdialog"], [role="menu"], [role="menubar"], [role="listbox"], [role="combobox"], [role="grid"], [role="tree"], [role="tablist"], [role="radiogroup"], [role="toolbar"], [role="application"]';
  const needsKeys = () => {
    let at = document.activeElement;
    while (at && at.shadowRoot && at.shadowRoot.activeElement) at = at.shadowRoot.activeElement;
    if (at && !at.matches(PLAIN)) return true;
    for (; at; at = at.parentElement || (at.getRootNode() || {}).host) if (at.matches(KEEPING)) return true;
    return false;
  };
  document.documentElement.addEventListener('mouseleave', (event) => {
    if (!event.buttons && !needsKeys()) tell({ type: 'release' });
  });
})()</script>`;

export const LIVE_HEAD = STYLE + SCRIPT;
