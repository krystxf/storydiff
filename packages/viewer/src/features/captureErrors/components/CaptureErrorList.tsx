import { formatThemeList } from '../../../lib/format.ts';
import type { CaptureFailure } from '../../../lib/model.ts';
import { getModel } from '../../../stores/viewer.ts';

const SIDES = {
  base: 'on the base',
  head: 'in this version',
  both: 'on either side',
} as const satisfies Record<CaptureFailure['side'], string>;
/** More than this many start folded: the stories that can be looked at come first then. */
const MAX_OPEN = 5;

/** The stories that could not be captured, at the top of the story list: which, in what themes, and why. */
export const CaptureErrorList = () => {
  const { failures, failedCount } = getModel();
  if (!failures.length) return null;
  return (
    <details className="capture-errors" id="capture-errors" open={failures.length <= MAX_OPEN}>
      <summary>{`${failedCount} not captured`}</summary>
      <ul>
        {failures.map((failure) => (
          <li key={[failure.id, failure.side, failure.error].join('\0')}>
            <strong>{`${failure.title} › ${failure.name}`}</strong>
            <span className="where">{`${formatThemeList(failure.themes)}, ${SIDES[failure.side]}`}</span>
            <pre>{failure.error}</pre>
          </li>
        ))}
      </ul>
    </details>
  );
};
