// A question before something that cannot be taken back in one press. "No" has the focus, and Esc is no.

import { Button, Dialog, Kbd } from '@storydiff/ui/react';
import { useRef } from 'react';

import { getTreeFallback } from '../../../lib/treeFocus.ts';

type Props = {
  /** The ids in it start with this: <id>-dialog, -title, -text, -keep and -yes. */
  id: string;
  isOpen: boolean;
  title: string;
  text: string;
  yes: string;
  no: string;
  onYes: () => void;
  onNo: () => void;
  /** The button the focus goes to when what asked is gone (the command menu). */
  returnTo: string;
};

export const ConfirmDialog = ({ id, isOpen, title, text, yes, no, onYes, onNo, returnTo }: Props) => {
  const keepRef = useRef<HTMLButtonElement>(null);

  const handleOpen = (event: Event): void => {
    event.preventDefault();
    keepRef.current?.focus();
  };
  const handleOpenChange = (isOpenNow: boolean): void => {
    if (!isOpenNow) onNo();
  };
  const getReturnFocus = (opener: Element | null): Element | null =>
    opener?.isConnected && opener !== document.body ? opener : document.getElementById(returnTo);

  return (
    <Dialog open={isOpen} onOpenChange={handleOpenChange}>
      <Dialog.Content
        className="palette reject-dialog"
        id={`${id}-dialog`}
        aria-labelledby={`${id}-title`}
        aria-describedby={`${id}-text`}
        onOpenAutoFocus={handleOpen}
        getReturnFocus={getReturnFocus}
        getFallbackFocus={getTreeFallback}
      >
        <form id={`${id}-form`} onSubmit={(event) => event.preventDefault()}>
          <Dialog.Title asChild>
            <h3 id={`${id}-title`}>{title}</h3>
          </Dialog.Title>
          <Dialog.Description asChild>
            <p className="submit-text" id={`${id}-text`}>
              {text}
            </p>
          </Dialog.Description>
          <div className="reject-buttons">
            <span className="reject-spacer" />
            <Dialog.Close asChild>
              <Button id={`${id}-keep`} ref={keepRef}>
                {no} <Kbd>esc</Kbd>
              </Button>
            </Dialog.Close>
            <Button tone="primary" className="reject-submit" id={`${id}-yes`} onClick={onYes}>
              {yes}
            </Button>
          </div>
        </form>
      </Dialog.Content>
    </Dialog>
  );
};
