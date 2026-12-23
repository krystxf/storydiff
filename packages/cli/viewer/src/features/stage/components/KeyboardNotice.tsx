import { Kbd } from '@storydiff/ui/react';

import { useViewer } from '../../../hooks/useViewer.ts';
import type { ViewerState } from '../../../stores/viewer.ts';
import { takeKeyboardBack } from '../utils/liveKeyboard.ts';

const selectIsInStory = (state: ViewerState): boolean => state.isKeyboardInStory;
const handleClick = (): void => takeKeyboardBack();

/** Why the shortcuts do nothing: a live story has the keyboard. Pressing it, or Esc in the story, takes it back. */
export const KeyboardNotice = () => {
  const isInStory = useViewer(selectIsInStory);
  if (!isInStory) return null;
  return (
    <button type="button" className="keyboard-notice" id="keyboard-notice" onClick={handleClick}>
      The story has the keyboard. Click here for the shortcuts <Kbd>esc</Kbd>
    </button>
  );
};
