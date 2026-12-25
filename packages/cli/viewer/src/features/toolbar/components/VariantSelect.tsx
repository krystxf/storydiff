import { Select } from '@storydiff/ui/react';
import type { KeyboardEvent } from 'react';

import { Tip } from '../../../components/Tip.tsx';
import { useViewer } from '../../../hooks/useViewer.ts';
import { capitalize } from '../../../lib/format.ts';
import { keepForPage } from '../../../lib/keyEvents.ts';
import { getChoices, type Axis } from '../../../lib/model.ts';
import { switchTo } from '../../../stores/navigation.ts';
import { setOpenSwitch } from '../../../stores/overlays.ts';
import { getCurrent } from '../../../stores/selectors.ts';
import { getModel, type ViewerState } from '../../../stores/viewer.ts';

const selectSwitch = (state: ViewerState) => ({ item: getCurrent(state), openSwitch: state.openSwitch });

const LABELS = { theme: 'Theme', device: 'Device' } as const satisfies Record<Axis, string>;
// NOTE: a device is named as its maker writes it (iPhone).
const formatChoice = (axis: Axis, name: string): string => (axis === 'theme' ? capitalize(name) : name);

// NOTE: the trigger only opens the menu (Enter, Space, the arrows). Radix would also pick a choice by its first
// letter, and letters are the page's shortcuts here (D, X, …).
const handleTriggerKeyDown = (event: KeyboardEvent<HTMLButtonElement>): void => {
  if (event.key.length !== 1 || event.key === ' ') return;
  event.preventDefault();
  keepForPage(event);
};

type Props = { axis: Axis };

/** The theme switch or the device switch: one option per theme (or device) the open story was captured in. It is for
 *  looking: a review decides the story in all of them at once. */
export const VariantSelect = ({ axis }: Props) => {
  const { item, openSwitch } = useViewer(selectSwitch);
  const names = item ? getChoices(getModel(), item, axis).map((choice) => choice[axis] ?? '') : [];
  const hasChoice = names.length >= 2;
  const name = item?.[axis] ?? '';
  const handleOpenChange = (isOpen: boolean): void => setOpenSwitch(isOpen ? axis : null);
  const handleValueChange = (value: string): void => switchTo(axis, value);
  return (
    <div className="inline-flex items-center" id={`${axis}-field`} hidden={!hasChoice}>
      <Select value={name} open={hasChoice && openSwitch === axis} onOpenChange={handleOpenChange} onValueChange={handleValueChange}>
        <Tip tip={LABELS[axis]} shortcut={axis}>
          <Select.Trigger
            id={`${axis}s`}
            data-value={name}
            aria-label={`${LABELS[axis]}: ${formatChoice(axis, name)}`}
            onKeyDown={handleTriggerKeyDown}
          >
            <span id={`${axis}-label`}>
              <Select.Value>{formatChoice(axis, name)}</Select.Value>
            </span>
          </Select.Trigger>
        </Tip>
        <Select.Content aria-label={LABELS[axis]} viewportId={`${axis}-menu`}>
          {names.map((choice) => (
            <Select.Item key={choice} value={choice}>
              {formatChoice(axis, choice)}
            </Select.Item>
          ))}
        </Select.Content>
      </Select>
    </div>
  );
};
