import { Tip } from '../../../components/Tip.tsx';
import { ToggleGroup } from '../../../components/ui/ToggleGroup.tsx';
import { useViewer } from '../../../hooks/useViewer.ts';
import type { ShortcutId } from '../../../lib/shortcuts.ts';
import { MODES, getCurrent, setMode, type CompareMode, type ViewerState } from '../../../stores/viewer.ts';

const MODE_SHORTCUTS = { '2up': 'mode2up', '1up': 'mode1up', swipe: 'modeSwipe', overlay: 'modeOverlay' } as const satisfies Record<
  CompareMode,
  ShortcutId
>;

const selectModes = (state: ViewerState) => ({ mode: state.mode, isChanged: getCurrent(state)?.status === 'changed' });
const isCompareMode = (value: string): value is CompareMode => MODES.some((m) => m.id === value);
// NOTE: a group of radios always has one chosen: a click on the chosen one keeps it.
const handleChange = (value: string): void => {
  if (isCompareMode(value)) setMode(value);
};

/** How to compare a changed story: 2 up, 1 up, Swipe or Overlay. */
export const CompareModes = () => {
  const { mode, isChanged } = useViewer(selectModes);
  return (
    <ToggleGroup
      type="single"
      orientation="horizontal"
      className="segmented"
      id="modes"
      aria-label="How to compare"
      hidden={!isChanged}
      value={mode === 'single' ? '' : mode}
      onValueChange={handleChange}
    >
      {MODES.map(({ id, label, tip }) => (
        <Tip key={id} tip={tip} shortcut={MODE_SHORTCUTS[id]}>
          <ToggleGroup.Item value={id} data-mode={id}>
            {label}
          </ToggleGroup.Item>
        </Tip>
      ))}
    </ToggleGroup>
  );
};
