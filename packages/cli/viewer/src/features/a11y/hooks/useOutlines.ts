import { useEffect } from 'react';

import { useViewer } from '../../../hooks/useViewer.ts';
import { getCurrent } from '../../../stores/selectors.ts';
import { viewport } from '../../../stores/viewport.ts';
import { paintOutlines } from '../utils/outlines.ts';
import { useA11yFocus } from './useA11yFocus.ts';

/** Keep the outlines in the story's frames in step with the panel: on when it is open, the pointed-at and
 *  pinned elements strong, and painted again whenever a frame loads. */
export const useOutlines = (): void => {
  const item = useViewer(getCurrent);
  const isOn = useViewer((state) => state.isA11yOpen);
  const focus = useA11yFocus();

  useEffect(() => {
    const paint = (): void =>
      paintOutlines(viewport.getStage(), { item, isOn, active: [...focus.hovered, ...(focus.pinned ? [focus.pinned] : [])] });
    paint();
    return viewport.onFrameLoad(paint);
  }, [item, isOn, focus]);
};
