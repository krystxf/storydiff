/* oxlint-disable typescript/no-unsafe-type-assertion */
// Under the stage: the overlay's opacity, and the button to hold for the old version.

import { Button } from '@storydiff/ui/react';
import type { ChangeEvent, CSSProperties, KeyboardEvent } from 'react';

import { Tip } from '../../../components/Tip.tsx';
import { useViewer } from '../../../hooks/useViewer.ts';
import { getCurrent } from '../../../stores/selectors.ts';
import type { ViewerState } from '../../../stores/viewer.ts';
import { hasBeforeToShow, hideBefore, setOpacity, showBefore } from '../../../stores/viewSwitches.ts';

const selectFoot = (state: ViewerState) => {
  const item = getCurrent(state);
  return {
    opacity: state.opacity,
    hasBlend: !!item && state.mode === 'overlay',
    hasBlink: hasBeforeToShow(state),
    isShowingBefore: state.isShowingBefore,
  };
};

/** Nothing to put under the stage: the stage gets the room. */
export const selectHasFoot = (state: ViewerState): boolean => {
  const foot = selectFoot(state);
  return foot.hasBlend || foot.hasBlink;
};

const handleOpacity = (event: ChangeEvent<HTMLInputElement>): void => setOpacity(Number(event.target.value));
const handleBlinkKeyDown = (event: KeyboardEvent<HTMLButtonElement>): void => {
  if (event.key === ' ' || event.key === 'Enter') showBefore();
};

export const StageFoot = () => {
  const foot = useViewer(selectFoot);
  const hasFoot = foot.hasBlend || foot.hasBlink;
  return (
    <footer className="detail-foot" id="foot" hidden={!hasFoot}>
      <label className="blend" id="blend" hidden={!foot.hasBlend}>
        <span>Before</span>
        <input
          type="range"
          id="opacity"
          min="0"
          max="100"
          step="1"
          value={foot.opacity}
          aria-label="How much of the new version shows"
          style={{ '--value': String(foot.opacity) } as CSSProperties}
          onChange={handleOpacity}
        />
        <span>After</span>
        <output id="opacity-value" htmlFor="opacity">{`${foot.opacity}%`}</output>
      </label>
      <Tip tip="Hold to see the old version" shortcut="before">
        <Button
          data-held={foot.isShowingBefore || undefined}
          id="blink"
          hidden={!foot.hasBlink}
          onPointerDown={showBefore}
          onPointerUp={hideBefore}
          onPointerLeave={hideBefore}
          onPointerCancel={hideBefore}
          onBlur={hideBefore}
          onKeyDown={handleBlinkKeyDown}
          onKeyUp={hideBefore}
        >
          Hold to see before
        </Button>
      </Tip>
    </footer>
  );
};
