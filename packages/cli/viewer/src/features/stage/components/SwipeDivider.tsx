import { Shape } from '@storydiff/ui/react';
import type { KeyboardEvent } from 'react';

import { consumeKey } from '../../../lib/keyEvents.ts';
import { viewport } from '../../../stores/viewport.ts';

const SPLIT_STEP = 0.02;
const STEPS: Partial<Record<string, number>> = {
  ArrowLeft: -SPLIT_STEP,
  ArrowDown: -SPLIT_STEP,
  ArrowRight: SPLIT_STEP,
  ArrowUp: SPLIT_STEP,
};

const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
  const step = STEPS[event.key];
  if (!step || event.altKey || event.ctrlKey || event.metaKey) return;
  event.preventDefault();
  consumeKey(event);
  viewport.setSplit(viewport.getSplit() + step);
};

/** Where before ends and after begins: dragged by the pointer (../utils/pointerGestures.ts) or moved with the arrows.
 *  The viewport places it and sets its value. */
export const SwipeDivider = () => (
  <div
    className="divider"
    // oxlint-disable-next-line jsx-a11y/role-has-required-aria-props -- aria-valuenow is set by the viewport (lib/stageDom.ts).
    role="slider"
    tabIndex={0}
    aria-label="Where before ends and after begins"
    aria-valuemin={0}
    aria-valuemax={100}
    onKeyDown={handleKeyDown}
  >
    <Shape />
  </div>
);
