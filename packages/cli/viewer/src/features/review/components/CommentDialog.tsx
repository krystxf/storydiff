// The end of a review in a report of a pull request: the comment to post there. Closing it goes back to
// the review, which can go on.

import { Button, Dialog, Kbd, Textarea } from '@storydiff/ui/react';
import { useRef, useState } from 'react';

import { useViewer } from '../../../hooks/useViewer.ts';
import { formatStoryCount } from '../../../lib/format.ts';
import { getTreeFallback } from '../../../lib/treeFocus.ts';
import { copyComment, setCommentOpen } from '../../../stores/reviewDialogs.ts';
import { countUndecided } from '../../../stores/selectors.ts';
import { viewerStore } from '../../../stores/viewer.ts';
import { getReviewComments } from '../api/commentReview.ts';

const formatText = (count: number, open: number): string => {
  const what = count === 1 ? 'Copy this comment' : `Copy these ${count} comments`;
  const post = `${what} and post ${count === 1 ? 'it' : 'each on its own'}, unchanged, as a normal comment on the pull request. A review in GitHub's own form is not read.`;
  return open ? `${post} ${formatStoryCount(open)} ${open === 1 ? 'is' : 'are'} not decided yet, and not part of it.` : post;
};

const CommentForm = () => {
  const copied = useViewer((state) => state.copied);
  const [isRefused, setIsRefused] = useState(false);
  const { comments, pullRequest } = getReviewComments(viewerStore.get());
  const handleCopy = async (comment: string): Promise<void> => setIsRefused(!(await copyComment(comment)));
  return (
    <form id="comment-form" className="overflow-y-auto" onSubmit={(event) => event.preventDefault()}>
      <Dialog.Title asChild>
        <h3 id="comment-title">Post your review</h3>
      </Dialog.Title>
      <Dialog.Description asChild>
        <p className="submit-text" id="comment-text">
          {formatText(comments.length, countUndecided(viewerStore.get()).open)}
        </p>
      </Dialog.Description>
      {comments.map((comment, n) => (
        <div key={comment} className="flex flex-col items-start gap-2">
          <Textarea
            readOnly
            className="font-mono"
            aria-label={comments.length === 1 ? 'The comment' : `Comment ${n + 1} of ${comments.length}`}
            value={comment}
            onFocus={(event) => event.target.select()}
          />
          <Button variant={copied.has(comment) ? 'secondary' : 'primary'} data-copy onClick={() => void handleCopy(comment)}>
            {`${copied.has(comment) ? 'Copied' : 'Copy'}${comments.length === 1 ? '' : ` comment ${n + 1}`}`}
          </Button>
        </div>
      ))}
      {isRefused ? (
        <p className="text-destructive" role="alert">
          The browser did not copy it. Select the text and copy it by hand.
        </p>
      ) : null}
      <div className="reject-buttons flex-wrap">
        <span className="reject-spacer" />
        <Dialog.Close asChild>
          <Button id="comment-close">
            Back to the review <Kbd>esc</Kbd>
          </Button>
        </Dialog.Close>
        <Button asChild className="inline-flex items-center no-underline">
          <a id="comment-link" href={pullRequest} target="_blank" rel="noopener noreferrer">
            Open the pull request
          </a>
        </Button>
      </div>
    </form>
  );
};

export const CommentDialog = () => {
  const isOpen = useViewer((state) => state.isCommentOpen);
  const contentRef = useRef<HTMLDivElement>(null);
  const handleOpen = (event: Event): void => {
    event.preventDefault();
    contentRef.current?.querySelector<HTMLElement>('[data-copy]')?.focus();
  };
  return (
    <Dialog open={isOpen} onOpenChange={setCommentOpen}>
      <Dialog.Content
        ref={contentRef}
        className="reject-dialog"
        id="comment-dialog"
        aria-labelledby="comment-title"
        aria-describedby="comment-text"
        onOpenAutoFocus={handleOpen}
        getReturnFocus={(opener) => (opener?.isConnected && opener !== document.body ? opener : document.getElementById('submit-review'))}
        getFallbackFocus={getTreeFallback}
      >
        {isOpen ? <CommentForm /> : null}
      </Dialog.Content>
    </Dialog>
  );
};
