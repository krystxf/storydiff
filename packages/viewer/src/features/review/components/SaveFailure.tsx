import { WarningIcon } from '../../../components/Icons.tsx';
import { useViewer } from '../../../hooks/useViewer.ts';
import type { ViewerState } from '../../../stores/viewer.ts';

const selectFailure = (state: ViewerState) => state.review?.failure ?? null;

/** A decision that the CLI could not save, over the story it is about: the whole reason, and another try. */
export const SaveFailure = () => {
  const failure = useViewer(selectFailure);
  if (!failure) return null;
  return (
    <div className="notice" id="save-failure" role="alert">
      <WarningIcon />
      <p>{`${failure.what}. ${failure.error}`}</p>
      <button type="button" className="text-button" onClick={failure.retry}>
        Try again
      </button>
    </div>
  );
};
