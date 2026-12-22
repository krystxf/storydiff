import { useStore } from 'zustand';
import { useShallow } from 'zustand/react/shallow';

import { viewerStore, type ViewerState } from '../stores/viewer.ts';

/** A slice of the viewer's state. The component renders again only when the slice changes (shallowly). */
export const useViewer = <T>(select: (state: ViewerState) => T): T => useStore(viewerStore, useShallow(select));
