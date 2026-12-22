import { useViewer } from '../hooks/useViewer.ts';
import type { ViewerState } from '../stores/viewer.ts';

const selectHint = (state: ViewerState): string => state.hint;

/** A word on why a key or a button did nothing. It goes by itself. */
export const Hint = () => {
  const hint = useViewer(selectHint);
  return (
    <div className="hint" id="hint" role="status">
      {hint}
    </div>
  );
};
