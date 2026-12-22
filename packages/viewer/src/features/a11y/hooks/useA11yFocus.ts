import { useStore } from 'zustand';
import { useShallow } from 'zustand/react/shallow';

import { a11yFocusStore, type A11yFocus } from '../../../stores/a11yFocus.ts';

/** The nodes pointed at and pinned. Pointing at the same ones again renders nothing. */
export const useA11yFocus = (): A11yFocus =>
  useStore(
    a11yFocusStore,
    useShallow((focus) => focus),
  );
