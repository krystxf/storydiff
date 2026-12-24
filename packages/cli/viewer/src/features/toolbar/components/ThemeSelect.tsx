import { Select } from '@storydiff/ui/react';
import type { KeyboardEvent } from 'react';

import { Tip } from '../../../components/Tip.tsx';
import { useViewer } from '../../../hooks/useViewer.ts';
import { capitalize } from '../../../lib/format.ts';
import { keepForPage } from '../../../lib/keyEvents.ts';
import { getVariants } from '../../../lib/model.ts';
import { setTheme } from '../../../stores/navigation.ts';
import { setThemeMenuOpen } from '../../../stores/overlays.ts';
import { getCurrent } from '../../../stores/selectors.ts';
import { getModel, type ViewerState } from '../../../stores/viewer.ts';

const selectThemes = (state: ViewerState) => ({ item: getCurrent(state), isOpen: state.isThemeMenuOpen });

// NOTE: the trigger only opens the menu (Enter, Space, the arrows). Radix would also pick a theme by its first
// letter, and letters are the page's shortcuts here (D, X, …).
const handleTriggerKeyDown = (event: KeyboardEvent<HTMLButtonElement>): void => {
  if (event.key.length !== 1 || event.key === ' ') return;
  event.preventDefault();
  keepForPage(event);
};

/** The theme switch: one option per theme the open story was captured in. It is for looking: a review decides
 *  the story in all its themes at once. */
export const ThemeSelect = () => {
  const { item, isOpen } = useViewer(selectThemes);
  const variants = item ? getVariants(getModel(), item) : [];
  const hasThemes = variants.length >= 2;
  const theme = item?.theme ?? '';
  return (
    <div className="theme-field inline-flex items-center" id="theme-field" hidden={!hasThemes}>
      <Select value={theme} open={hasThemes && isOpen} onOpenChange={setThemeMenuOpen} onValueChange={setTheme}>
        <Tip tip="Theme" shortcut="theme">
          <Select.Trigger id="themes" data-value={theme} aria-label={`Theme: ${capitalize(theme)}`} onKeyDown={handleTriggerKeyDown}>
            <span id="theme-label">
              <Select.Value>{capitalize(theme)}</Select.Value>
            </span>
          </Select.Trigger>
        </Tip>
        <Select.Content aria-label="Theme" viewportId="theme-menu">
          {variants.map((variant) => (
            <Select.Item key={variant.theme} value={variant.theme}>
              {capitalize(variant.theme)}
            </Select.Item>
          ))}
        </Select.Content>
      </Select>
    </div>
  );
};
