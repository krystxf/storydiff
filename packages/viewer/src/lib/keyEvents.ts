// A key a component handled itself (the tree's arrows, a zoomed story's arrows, the swipe divider)
// is marked here, and the page's shortcuts (app/useShortcuts.ts) leave it alone.
// NOTE: a mark rather than defaultPrevented, because Radix prevents the default of keys it only
// looks at (Escape over a tooltip).
const consumedEvents = new WeakSet<Event>();

export const consumeKey = (event: Event | { nativeEvent: Event }): void => {
  consumedEvents.add('nativeEvent' in event ? event.nativeEvent : event);
};
export const isKeyConsumed = (event: Event): boolean => consumedEvents.has(event);

const pageKeyEvents = new WeakSet<Event>();
/** A component kept a key from its own handling (by preventing the default) so that it stays the page's
 *  shortcut: the theme select would choose a theme by its first letter. */
export const keepForPage = (event: Event | { nativeEvent: Event }): void => {
  pageKeyEvents.add('nativeEvent' in event ? event.nativeEvent : event);
};
/** A control used the key itself (the arrows in a radio group, Enter on a button): the page leaves it. */
export const isKeyUsed = (event: Event): boolean => event.defaultPrevented && !pageKeyEvents.has(event);

/** The platform's modifier for shortcuts: ⌘ on a Mac (and iPhone, iPad), Ctrl elsewhere. */
export const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

/** The key is typed into a text field (the opacity slider is not text). */
export const isTyping = (target: EventTarget | null): boolean =>
  target instanceof Element && target.matches('input:not([type="range"]), textarea');
