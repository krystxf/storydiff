import { useMediaQuery } from '../../../hooks/useMediaQuery.ts';
import { useViewer } from '../../../hooks/useViewer.ts';

/** The list is a drawer there, or takes the whole height of the sidebar. */
const NO_ROOM_QUERY = '(max-width: 860px), (max-height: 760px)';

/** Whether the comments on a story are above it: the sidebar is hidden, or has no room for them. */
export const useIsAboveStory = (): boolean => {
  const hasNoRoom = useMediaQuery(NO_ROOM_QUERY);
  return useViewer((state) => state.isSidebarHidden) || hasNoRoom;
};
