import type { ReactNode } from 'react';

import { DiffIcon, FlashIcon, FocusIcon } from '../../../components/Icons.tsx';
import { Tip } from '../../../components/Tip.tsx';
import { Toggle } from '../../../components/ui/Toggle.tsx';
import { useViewer } from '../../../hooks/useViewer.ts';
import type { ShortcutId } from '../../../lib/shortcuts.ts';
import { getCurrent, hasDiff, isDiffShown, setDiff, setFlash, setFocusDiff, type ViewerState } from '../../../stores/viewer.ts';

const LIVE_NOTE =
  'A live story can sit or render a little differently from its screenshot, so the highlight would not line up. Press L for the snapshots.';

const selectDiff = (state: ViewerState) => {
  const item = getCurrent(state);
  const isAvailable = hasDiff(item);
  return {
    isAvailable,
    isOffForLive: isAvailable && !isDiffShown(state, item),
    isDiffOn: state.isDiffOn,
    isFocusDiffOn: state.isFocusDiffOn,
    isFlashOn: state.isFlashOn,
  };
};

type DiffToggleProps = {
  id: string;
  tip: string;
  shortcut: ShortcutId;
  isOn: boolean;
  isAvailable: boolean;
  isOffForLive: boolean;
  onChange: (isOn: boolean) => void;
  className: string;
  label?: string;
  children: ReactNode;
};

/** A diff layer's switch. While the stories are live it is off, and its tooltip says why.
 *  (aria-disabled: a disabled button gets no hover for its tooltip.) */
const DiffToggle = ({ id, tip, shortcut, isOn, isAvailable, isOffForLive, onChange, className, label, children }: DiffToggleProps) => (
  <Tip tip={isOffForLive ? `${tip}: off for live stories` : tip} shortcut={shortcut} note={isOffForLive ? LIVE_NOTE : undefined}>
    <Toggle
      id={id}
      className={className}
      aria-label={label}
      pressed={isAvailable && !isOffForLive && isOn}
      disabled={!isAvailable}
      aria-disabled={isOffForLive ? 'true' : undefined}
      onPressedChange={() => onChange(!isOn)}
    >
      {children}
    </Toggle>
  </Tip>
);

/** Diff (the changed pixels in green), Focus (dim the rest) and Flash (blink the changes). */
export const DiffControls = () => {
  const { isAvailable, isOffForLive, isDiffOn, isFocusDiffOn, isFlashOn } = useViewer(selectDiff);
  const availability = { isAvailable, isOffForLive };
  return (
    <div className="diff-controls" role="group" aria-label="Show the changes" hidden={!isAvailable}>
      <DiffToggle
        id="diff-toggle"
        className="icon-button diff-pill"
        tip="Show the changed pixels"
        shortcut="diff"
        isOn={isDiffOn}
        onChange={setDiff}
        {...availability}
      >
        <DiffIcon />
        <span>Diff</span>
      </DiffToggle>
      <DiffToggle
        id="diff-focus"
        className="icon-button"
        label="Focus on the changes"
        tip="Focus on the changes"
        shortcut="focusDiff"
        isOn={isFocusDiffOn}
        onChange={setFocusDiff}
        {...availability}
      >
        <FocusIcon />
      </DiffToggle>
      <DiffToggle
        id="diff-flash"
        className="icon-button"
        label="Flash the changes"
        tip="Flash the changes"
        shortcut="flash"
        isOn={isFlashOn}
        onChange={setFlash}
        {...availability}
      >
        <FlashIcon />
      </DiffToggle>
    </div>
  );
};
