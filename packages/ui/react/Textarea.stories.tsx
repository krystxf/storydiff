import type { Meta, StoryObj } from '@storybook/react-vite';

import { Button } from './Button.tsx';
import { Dialog } from './Dialog.tsx';
import { Textarea } from './Textarea.tsx';

const meta = {
  title: 'UI/Textarea',
  component: Textarea,
  args: { placeholder: 'What is wrong?', rows: 3 },
  render: (args) => (
    <div className="grid max-w-md gap-1.5">
      <label htmlFor="message" className="font-semibold">
        Message
      </label>
      <Textarea id="message" {...args} />
    </div>
  ),
} satisfies Meta<typeof Textarea>;
export default meta;

type Story = StoryObj<typeof meta>;

export const Empty: Story = {};
export const Filled: Story = { args: { defaultValue: 'The button lost its padding.' } };
export const Focused: Story = { args: { autoFocus: true } };
/** Longer than it may be: it scrolls. */
export const LongText: Story = {
  args: { defaultValue: Array.from({ length: 16 }, (_, n) => `Line ${n + 1} of a long message.`).join('\n') },
};
export const Disabled: Story = { args: { disabled: true, defaultValue: 'The button lost its padding.' } };
export const Invalid: Story = { args: { 'aria-invalid': true } };
export const InvalidFocused: Story = { args: { 'aria-invalid': true, autoFocus: true } };

export const InADialog: Story = {
  render: (args) => (
    <Dialog defaultOpen>
      <Dialog.Content aria-describedby={undefined}>
        <div className="grid min-h-0 gap-2.5 overflow-y-auto px-7 pt-6 pb-5.5">
          <Dialog.Title className="text-[22px] font-medium">Reject Primary</Dialog.Title>
          <label htmlFor="reason" className="font-semibold">
            What is wrong? (optional)
          </label>
          <Textarea id="reason" {...args} />
          <div className="mt-1.5 flex justify-end gap-2">
            <Dialog.Close asChild>
              <Button>Cancel</Button>
            </Dialog.Close>
            <Button variant="primary">Reject</Button>
          </div>
        </div>
      </Dialog.Content>
    </Dialog>
  ),
};
