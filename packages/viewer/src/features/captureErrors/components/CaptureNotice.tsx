import { WarningIcon } from '../../../components/Icons.tsx';
import { formatStoryCount } from '../../../lib/format.ts';
import { getModel, showList } from '../../../stores/viewer.ts';

const focusSection = (): void => {
  const section = document.getElementById('capture-errors');
  if (!(section instanceof HTMLDetailsElement)) return;
  section.open = true;
  document.getElementById('list')?.scrollTo({ top: 0 });
  section.querySelector<HTMLElement>('summary')?.focus({ preventScroll: true });
};
const handleShow = (): void => {
  showList();
  // NOTE: the list can scroll and take the focus only once it is on screen.
  requestAnimationFrame(focusSection);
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
