// Outlining the elements of React Native results: they come with `rect`, the element's rectangle on
// the screenshot in its pixels, and no DOM to find them in. The boxes sit on the canvas over the
// screenshot, in the canvas's CSS pixels (screenshot pixels over the capture's scale), so they move
// and zoom with it.

import type { A11yNode } from '@storydiff/report-data';

import type { Item } from '../../../lib/model.ts';

export type Box = { node: A11yNode; left: number; top: number; width: number; height: number };

/** A box per element with a rectangle, in canvas pixels; elements without one (axe's) have none. */
export const getBoxes = (nodes: readonly A11yNode[], scale: number): Box[] =>
  nodes.flatMap((node) => {
    const rect = node.rect;
    if (!rect || !(rect.width > 0) || !(rect.height > 0) || !(scale > 0)) return [];
    return [{ node, left: rect.x / scale, top: rect.y / scale, width: rect.width / scale, height: rect.height / scale }];
  });

/** Every violating element of the story that can be outlined by its rectangle. */
export const getItemBoxes = (item: Item | null, scale: number): Box[] =>
  getBoxes(
    (item?.a11y?.violations ?? []).flatMap((rule) => rule.nodes),
    scale,
  );
