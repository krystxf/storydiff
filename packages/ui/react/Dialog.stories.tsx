import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';

import { Button } from './Button.tsx';
import { Dialog } from './Dialog.tsx';

const meta = { title: 'UI/Dialog', component: Dialog } satisfies Meta<typeof Dialog>;
export default meta;

type Story = StoryObj<typeof meta>;

type ContentProps = { paragraphs?: number };

const Content = ({ paragraphs = 1 }: ContentProps) => (
  <Dialog.Content>
    <div className="grid min-h-0 gap-2.5 overflow-y-auto px-7 pt-6 pb-5.5">
      <Dialog.Title className="text-[22px] font-medium">Submit review?</Dialog.Title>
      <Dialog.Description className="text-on-surface-variant">
        3 stories are not reviewed yet. They will be reported as not reviewed.
      </Dialog.Description>
      {Array.from({ length: paragraphs - 1 }, (_, n) => (
        <p key={n}>Story {n + 1} is not reviewed.</p>
      ))}
      <div className="mt-1.5 flex justify-end gap-2">
        <Dialog.Close asChild>
          <Button>Keep reviewing</Button>
        </Dialog.Close>
        <Dialog.Close asChild>
          <Button variant="primary">Submit</Button>
        </Dialog.Close>
      </div>
    </div>
  </Dialog.Content>
);

export const Open: Story = {
  render: () => (
    <Dialog defaultOpen>
      <Content />
    </Dialog>
  ),
};

/** Taller than it may be: its content scrolls. */
export const LongContent: Story = {
  render: () => (
    <Dialog defaultOpen>
      <Content paragraphs={30} />
    </Dialog>
  ),
};

const DialogWithButton = () => {
  const [isOpen, setIsOpen] = useState(false);
  return (
    <>
      <Button onClick={() => setIsOpen(true)}>Submit review</Button>
      <Dialog open={isOpen} onOpenChange={setIsOpen}>
        <Content />
      </Dialog>
    </>
  );
};

/** Closing it gives the focus back to the button. */
export const FromAButton: Story = { render: () => <DialogWithButton /> };
