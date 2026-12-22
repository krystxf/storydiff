import type { KeyboardEvent } from 'react';
import { Shape } from '../../../components/Shape.tsx';
import { consumeKey } from '../../../lib/keyEvents.ts';
import { viewport } from '../../../stores/viewport.ts';

const SPLIT_STEP = 0.02;

const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
  event.preventDefault();
  consumeKey(event);
  viewport.setSplit(viewport.getSplit() + (event.key === 'ArrowLeft' ? -SPLIT_STEP : SPLIT_STEP));
};

/** Where before ends and after begins: dragged by the pointer (../utils/gestures.ts) or moved with the arrows.
 *  The viewport places it and sets its value. */
export const SwipeDivider = () => (
  <div
    className="divider"
    // eslint-disable-next-line jsx-a11y-x/role-has-required-aria-props -- aria-valuenow is set by the viewport (stores/viewport.ts).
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
