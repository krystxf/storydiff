// A control's tooltip: what it does, its key chips from the shortcut registry, and a note under it.
// It shows after a moment under the pointer, or at once when the control gets the keyboard focus
// (not on a click, and never for a text field, which would be covered while typing).
import type { FocusEvent, ReactElement, ReactNode } from 'react';
import { cn } from '@storydiff/ui/react';
import { IS_MAC } from '../lib/keyEvents.ts';
import { getShortcutKeys, type ShortcutId } from '../lib/shortcuts.ts';
import { Kbd } from './ui/Kbd.tsx';
import { Tooltip } from './ui/Tooltip.tsx';

type Props = {
  tip: ReactNode;
  /** The shortcut whose keys the tip shows. */
  shortcut?: ShortcutId;
  note?: ReactNode;
  children: ReactElement;
};

/** Radix opens a tooltip on any focus that did not come from the pointer; the report only does for the focus
 *  ring (:focus-visible), and never for a text field. */
const handleFocus = (event: FocusEvent<HTMLElement>): void => {
  const isRing = event.currentTarget.matches(':focus-visible');
  if (!isRing || event.currentTarget.matches('input, textarea')) event.preventDefault();
};

export const Tip = ({ tip, shortcut, note, children }: Props) => {
  const keys = shortcut ? getShortcutKeys(shortcut, { isMac: IS_MAC }) : [];
  return (
    <Tooltip>
      <Tooltip.Trigger asChild onFocus={handleFocus}>
        {children}
      </Tooltip.Trigger>
      <Tooltip.Content>
        <div className="flex items-center gap-2">
          <span>{tip}</span>
          {keys.map((key, n) => (
            <Kbd
              key={key}
              className={cn(
                'rounded-xs px-1.5 py-px font-mono text-[11.5px]/[1.4] font-medium text-inherit',
                'bg-[color-mix(in_oklch,var(--surface)_18%,transparent)]',
                n > 0 && '-ml-1',
              )}
            >
              {key}
            </Kbd>
          ))}
        </div>
        {note ? <div className="mt-0.5 text-[11.5px] font-normal opacity-70">{note}</div> : null}
      </Tooltip.Content>
    </Tooltip>
  );
};
