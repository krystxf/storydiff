/** For a button that is gone once it is pressed: the keyboard goes on in the story list, or in the search when that lists nothing. */
export const focusStoryTree = (): void =>
  (document.querySelector<HTMLElement>('[role="tree"] [tabindex="0"]') ?? document.getElementById('search'))?.focus();

/** For a dialog opened from a line of the story tree, which the dialog can filter out (a command, a decision):
 *  the focus then goes to the tree's Tab stop. */
export const getTreeFallback = (opener: Element | null) => {
  const tree = opener?.closest('[role="tree"]');
  return (): HTMLElement | null => (tree?.isConnected ? tree.querySelector<HTMLElement>('[tabindex="0"]') : null);
};
