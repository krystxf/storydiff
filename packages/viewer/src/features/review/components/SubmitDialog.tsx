// Submit with stories still undecided: the reviewer is asked first.
import { useRef } from 'react';
import { Dialog } from '../../../components/ui/Dialog.tsx';
import { formatStoryCount } from '../../../lib/format.ts';
import { getTreeFallback } from '../../../lib/treeFocus.ts';
import { useViewer } from '../../../hooks/useViewer.ts';
import { closeSubmitAsk, getProgress, submitReview, type ViewerState } from '../../../stores/viewer.ts';

const selectSubmit = (state: ViewerState) => {
  const { done, rejected, total } = getProgress(state);
  return { isOpen: state.isSubmitAskOpen, open: total - done - rejected };
};

const formatQuestion = (open: number): string =>
  `${formatStoryCount(open)} ${open === 1 ? 'is' : 'are'} not reviewed yet. ${open === 1 ? 'It' : 'They'} will be reported as not reviewed.`;

const handleOpenChange = (isOpen: boolean): void => {
  if (!isOpen) closeSubmitAsk();
};

/** Back to the button that asked; when the command menu asked (it is gone), to Submit review. */
const getReturnFocus = (opener: Element | null): Element | null =>
  opener?.isConnected && opener !== document.body ? opener : document.getElementById('submit-review');

export const SubmitDialog = () => {
  const keepRef = useRef<HTMLButtonElement>(null);
  const { isOpen, open } = useViewer(selectSubmit);

  const handleOpen = (event: Event): void => {
    event.preventDefault();
    keepRef.current?.focus();
  };

  return (
    <Dialog open={isOpen} onOpenChange={handleOpenChange}>
      <Dialog.Content
        className="palette reject-dialog"
        id="submit-dialog"
        aria-labelledby="submit-title"
        aria-describedby="submit-text"
        onOpenAutoFocus={handleOpen}
        getReturnFocus={getReturnFocus}
        getFallbackFocus={getTreeFallback}
      >
        <form id="submit-form" onSubmit={(event) => event.preventDefault()}>
          <Dialog.Title asChild>
            <h3 id="submit-title">Submit review?</h3>
          </Dialog.Title>
          <Dialog.Description asChild>
            <p className="submit-text" id="submit-text">
              {formatQuestion(open)}
            </p>
          </Dialog.Description>
          <div className="reject-buttons">
            <span className="reject-spacer" />
            <Dialog.Close asChild>
              <button type="button" className="text-button" id="submit-keep" ref={keepRef}>
                Keep reviewing <kbd>esc</kbd>
              </button>
            </Dialog.Close>
            <button type="button" className="text-button reject-submit" id="submit-yes" onClick={submitReview}>
              Submit
            </button>
          </div>
        </form>
      </Dialog.Content>
    </Dialog>
  );
};
