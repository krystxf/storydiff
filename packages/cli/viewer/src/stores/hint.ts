// The hint on the page: why the last key or button did nothing. It goes away by itself.

import { viewerStore } from './viewer.ts';

const { setState: set } = viewerStore;

const HINT_MS = 5000;
let hintTimer: ReturnType<typeof setTimeout> | undefined;
export const showHint = (hint: string): void => {
  clearTimeout(hintTimer);
  set({ hint });
  hintTimer = setTimeout(() => set({ hint: '' }), HINT_MS);
};
