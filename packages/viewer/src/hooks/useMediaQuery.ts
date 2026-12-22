import { useSyncExternalStore } from 'react';

/** A media query's match, kept current. */
export const useMediaQuery = (query: string): boolean =>
  useSyncExternalStore(
    (onChange) => {
      const list = matchMedia(query);
      list.addEventListener('change', onChange);
      return () => list.removeEventListener('change', onChange);
    },
    () => matchMedia(query).matches,
  );

/** A narrow or short screen (a phone upright or on its side): the list is a drawer. */
export const NARROW_QUERY = '(max-width: 860px), (max-height: 500px)';
