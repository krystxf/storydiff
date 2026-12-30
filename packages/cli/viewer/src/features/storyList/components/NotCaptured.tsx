import { formatStoryCount, formatStoryName } from '../../../lib/format.ts';
import type { CaptureError } from '../../../lib/model.ts';
import { formatCapture } from '../../../stores/selectors.ts';
import { getModel } from '../../../stores/viewer.ts';

const SIDE = { base: 'on the base', head: 'with your changes', both: 'on both sides' } as const satisfies Record<
  CaptureError['side'],
  string
>;

/** The captures that failed, with the reason. They were not compared, so no filter or search hides them. */
export const NotCaptured = () => {
  const { errors, failedCount } = getModel();
  if (!errors.length) return null;
  return (
    <details className="not-captured" id="not-captured" open>
      <summary className="group-title">{`${formatStoryCount(failedCount)} not captured, so not compared`}</summary>
      <ul>
        {errors.map((error) => (
          <li key={error.key}>
            <strong>{`${formatStoryName(error)} (${formatCapture(error)})`}</strong>
            <span>{`Failed ${SIDE[error.side]}: ${error.error}`}</span>
          </li>
        ))}
      </ul>
    </details>
  );
};
