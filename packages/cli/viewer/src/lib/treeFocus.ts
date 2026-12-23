/** For a dialog opened from a line of the story tree, which the dialog can filter out (a command, a decision):
 *  the focus then goes to the tree's Tab stop. */
export const getTreeFallback = (opener: Element | null) => {
  const tree = opener?.closest('[role="tree"]');
  return (): HTMLElement | null => (tree?.isConnected ? tree.querySelector<HTMLElement>('[tabindex="0"]') : null);
};
