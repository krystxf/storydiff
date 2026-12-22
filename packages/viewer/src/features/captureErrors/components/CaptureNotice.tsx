import { flushSync } from 'react-dom';
import { WarningIcon } from '../../../components/Icons.tsx';
import { formatStoryCount } from '../../../lib/format.ts';
import { getModel, showList } from '../../../stores/viewer.ts';

const handleShow = (): void => {
  // eslint-disable-next-line @eslint-react/dom-no-flush-sync -- the list must be on screen before it can scroll and take the focus.
  flushSync(showList);
  const section = document.getElementById('capture-errors');
  if (!(section instanceof HTMLDetailsElement)) return;
  section.open = true;
  document.getElementById('list')?.scrollTo({ top: 0 });
  section.querySelector<HTMLElement>('summary')?.focus({ preventScroll: true });
};

/** Over the open story: some stories could not be captured, so the report is not the whole picture. */
export const CaptureNotice = () => {
  const { failedCount, meta } = getModel();
  if (!failedCount) return null;
  const isOne = failedCount === 1;
  const text = `${formatStoryCount(failedCount)} could not be captured, so ${isOne ? 'it was' : 'they were'} not compared.`;
  return (
    <section className="notice" id="capture-notice" aria-label="Stories that could not be captured">
      <WarningIcon />
      <p>{meta.review ? `${text} The review cannot pass until ${isOne ? 'it is' : 'they are'}.` : text}</p>
      <button type="button" className="text-button" id="show-capture-errors" onClick={handleShow}>
        Show
      </button>
    </section>
  );
};
