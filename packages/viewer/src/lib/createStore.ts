// A small external store: one state object, replaced on every change, that components read with
// useViewer (hooks/useViewer.ts) and that plain functions (the actions, the keyboard) read and write.
export type Store<T> = {
  get: () => T;
  set: (patch: Partial<T> | ((state: T) => Partial<T>)) => void;
  subscribe: (listener: () => void) => () => void;
};

const isSameAs = <T extends object>(state: T, patch: Partial<T>): boolean =>
  Object.entries(patch).every(([key, value]) => Object.is(value, state[key as keyof T]));

export const createStore = <T extends object>(initial: T): Store<T> => {
  let state = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => state,
    set: (patch) => {
      const next = typeof patch === 'function' ? patch(state) : patch;
      if (isSameAs(state, next)) return;
      state = { ...state, ...next };
      listeners.forEach((listener) => listener());
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
};
