import { useRef, useSyncExternalStore } from 'react';

import { viewerStore, type ViewerState } from '../stores/viewer.ts';

const isShallowEqual = (a: unknown, b: unknown): boolean => {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b || Array.isArray(a) !== Array.isArray(b)) return false;
  const aEntries = Object.entries(a);
  return (
    aEntries.length === Object.keys(b).length && aEntries.every(([key, value]) => Object.is(value, (b as Record<string, unknown>)[key]))
  );
};

/** A slice of the viewer's state. The component renders again only when the slice changes (shallowly). */
export const useViewer = <T>(select: (state: ViewerState) => T): T => {
  const cache = useRef<{ state: ViewerState; value: T } | null>(null);
  const getSlice = (): T => {
    const state = viewerStore.get();
    const last = cache.current;
    if (last?.state === state) return last.value;
    const value = select(state);
    cache.current = { state, value: last && isShallowEqual(last.value, value) ? last.value : value };
    return cache.current.value;
  };
  return useSyncExternalStore(viewerStore.subscribe, getSlice, getSlice);
};
