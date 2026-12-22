// The outlines of React Native results over the screenshot, in the pane that shows the version the
// issues were found in: faint for every element, strong for the ones pointed at or pinned in the
// panel. The panel is how a keyboard or screen reader reaches the issues; the boxes only show where
// they are, so they are hidden from assistive technology like the outlines in a rendered story.

import { useLayoutEffect, useSyncExternalStore } from 'react';

import { useViewer } from '../../../hooks/useViewer.ts';
import type { Item } from '../../../lib/model.ts';
import { a11yFocusStore } from '../../../stores/a11yFocus.ts';
import { getModel } from '../../../stores/viewer.ts';
import { viewport } from '../../../stores/viewport.ts';
import { getItemBoxes } from '../utils/boxes.ts';

type Props = { item: Item };

export const A11yBoxes = ({ item }: Props) => {
  const isOn = useViewer((state) => state.isA11yOpen);
  const focus = useSyncExternalStore(a11yFocusStore.subscribe, a11yFocusStore.get);
  const boxes = isOn ? getItemBoxes(item, getModel().scale) : [];
  const hasBoxes = boxes.length > 0;
  // NOTE: the swipe clips the boxes from the divider on, as the new version: boxes that just came need their clip.
  useLayoutEffect(() => {
    if (hasBoxes) viewport.refresh();
  }, [hasBoxes]);
  if (!hasBoxes) return null;
  const active = new Set([...focus.hovered, ...(focus.pinned ? [focus.pinned] : [])]);
  // NOTE: a strong box is drawn last, over the faint ones it overlaps.
  const ordered = [...boxes.filter((box) => !active.has(box.node)), ...boxes.filter((box) => active.has(box.node))];
  return (
    <div className="a11y-boxes" aria-hidden="true">
      {ordered.map((box) => (
        <div
          key={boxes.indexOf(box)}
          className="a11y-box"
          data-active={active.has(box.node) ? '' : undefined}
          style={{ left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px` }}
        />
      ))}
    </div>
  );
};
