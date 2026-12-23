/* oxlint-disable typescript/no-unsafe-type-assertion */
// Under the stage: the overlay's opacity, the button to hold for the old version, and (in a report for
// a pull request) the comment that approves the change.

import { Button } from '@storydiff/ui/react';
import type { ChangeEvent, CSSProperties, KeyboardEvent } from 'react';

import { Tip } from '../../../components/Tip.tsx';
import { useViewer } from '../../../hooks/useViewer.ts';
import {
  copyApproval,
  formatApproval,
  getCurrent,
  getModel,
  hasBeforeToShow,
  hideBefore,
  setOpacity,
  showBefore,
  type ViewerState,
} from '../../../stores/viewer.ts';

const selectFoot = (state: ViewerState) => {
  const item = getCurrent(state);
  const isChanged = item?.status === 'changed';
  return {
    item,
    opacity: state.opacity,
    hasBlend: !!item && state.mode === 'overlay',
    hasBlink: hasBeforeToShow(state),
    // NOTE: approving by comment is for CI; a review decides in the page.
    hasApprove: !!item && isChanged && getModel().meta.approvals && !state.review,
    isShowingBefore: state.isShowingBefore,
    isCopied: state.isCopied,
  };
};

/** Nothing to put under the stage: the stage gets the room. */
export const selectHasFoot = (state: ViewerState): boolean => {
  const foot = selectFoot(state);
  return foot.hasBlend || foot.hasBlink || foot.hasApprove;
};

const handleOpacity = (event: ChangeEvent<HTMLInputElement>): void => setOpacity(Number(event.target.value));
const handleBlinkKeyDown = (event: KeyboardEvent<HTMLButtonElement>): void => {
  if (event.key === ' ' || event.key === 'Enter') showBefore();
};
const handleCopy = (): void => void copyApproval();

export const StageFoot = () => {
  const foot = useViewer(selectFoot);
  const hasFoot = foot.hasBlend || foot.hasBlink || foot.hasApprove;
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
      <div className="approve" id="approve" hidden={!foot.hasApprove}>
        <span>To approve, comment on the pull request:</span>
        <code id="approve-text">{foot.item ? formatApproval(foot.item) : ''}</code>
        <Button id="copy" onClick={handleCopy}>
          {foot.isCopied ? 'Copied' : 'Copy'}
        </Button>
      </div>
    </footer>
  );
};
