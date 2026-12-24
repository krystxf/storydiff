// The reject dialog: a reason (optional), then the story is rejected in all its themes and the next one
// opens. A rejected story opens it again, to edit the reason or withdraw the rejection. In a report of a
// pull request it also takes a comment, which goes with an approval or stands alone.

import { Button, Dialog, Kbd, Textarea } from '@storydiff/ui/react';
import { useState, type ChangeEvent, type FormEvent, type KeyboardEvent } from 'react';

import { useViewer } from '../../../hooks/useViewer.ts';
import { capitalize, formatThemeList, formatTitle } from '../../../lib/format.ts';
import { IS_MAC } from '../../../lib/keyEvents.ts';
import { getToReview, type Item } from '../../../lib/model.ts';
import { getTreeFallback } from '../../../lib/treeFocus.ts';
import { getRejectDraft, keepRejectDraft } from '../../../stores/review.ts';
import { closeReject, getRejecting, submitComment, submitReject, withdrawReject } from '../../../stores/reviewDialogs.ts';
import { getMessage, getStoryState } from '../../../stores/selectors.ts';
import { getModel, type ViewerState } from '../../../stores/viewer.ts';

const formatStoryLine = (item: Item): string => {
  const model = getModel();
  const themes = getToReview(model, item).map((v) => v.theme);
  const themeNote = model.themes.length > 1 ? ` · ${capitalize(formatThemeList(themes))} theme${themes.length > 1 ? 's' : ''}` : '';
  return `${formatTitle(item.title)} › ${item.name}${themeNote}`;
};

const selectRejecting = (state: ViewerState) => {
  const item = getRejecting(state);
  return {
    item,
    message: item ? getMessage(state, item) : null,
    isRejected: getStoryState(state, item) === 'rejected',
    isComment: state.isCommenting,
  };
};

const handleOpenChange = (isOpen: boolean): void => {
  if (!isOpen) closeReject();
};

type FormProps = { item: Item; message: string | null; isRejected: boolean; isComment: boolean };

/** The dialog's form. It is made anew each time the dialog opens, with what was typed in it before, or
 *  else the message the story has. */
const RejectForm = ({ item, message, isRejected, isComment }: FormProps) => {
  const [text, setText] = useState(getRejectDraft(item) ?? message ?? '');
  const submit = isComment ? submitComment : submitReject;

  const handleChange = (event: ChangeEvent<HTMLTextAreaElement>): void => {
    setText(event.target.value);
    keepRejectDraft(item, event.target.value);
  };

  const handleSubmit = (event: FormEvent): void => {
    event.preventDefault();
    submit(text);
  };
  const handleReasonKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey)) return;
    event.preventDefault();
    submit(text);
  };

  return (
    <form id="reject-form" onSubmit={handleSubmit}>
      <Dialog.Title asChild>
        <h3 id="reject-title">{`${isComment ? 'Comment on' : 'Reject'} ${item.name}`}</h3>
      </Dialog.Title>
      <Dialog.Description asChild>
        <p className="reject-story" id="reject-story-name">
          {formatStoryLine(item)}
        </p>
      </Dialog.Description>
      <label htmlFor="reject-reason">{isComment ? 'Your comment' : 'What is wrong? (optional)'}</label>
      <Textarea
        id="reject-reason"
        name="storydiff-reject-reason"
        rows={5}
        maxLength={2000}
        spellCheck
        value={text}
        onChange={handleChange}
        onKeyDown={handleReasonKeyDown}
      />
      <div className="reject-buttons">
        <Button id="reject-withdraw" hidden={!isRejected} onClick={withdrawReject}>
          Withdraw rejection
        </Button>
        <span className="reject-spacer" />
        <Dialog.Close asChild>
          <Button id="reject-cancel">
            Cancel <Kbd>esc</Kbd>
          </Button>
        </Dialog.Close>
        <Button type="submit" variant="primary" className="reject-submit" id="reject-submit">
          {isComment ? 'Save' : 'Reject'} <Kbd>{IS_MAC ? '⌘↵' : 'Ctrl↵'}</Kbd>
        </Button>
      </div>
    </form>
  );
};

export const RejectDialog = () => {
  const { item, ...form } = useViewer(selectRejecting);

  // NOTE: the reason takes the focus; closing goes back to what opened the dialog (packages/ui/react/Dialog.tsx).
  const handleOpen = (event: Event): void => {
    event.preventDefault();
    document.getElementById('reject-reason')?.focus();
  };

  return (
    <Dialog open={!!item} onOpenChange={handleOpenChange}>
      <Dialog.Content
        className="reject-dialog"
        id="reject-dialog"
        aria-labelledby="reject-title"
        aria-describedby="reject-story-name"
        onOpenAutoFocus={handleOpen}
        getFallbackFocus={getTreeFallback}
      >
        {item ? <RejectForm key={item.key} item={item} {...form} /> : null}
      </Dialog.Content>
    </Dialog>
  );
};
