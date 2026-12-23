import type { Meta, StoryObj } from '@storybook/react-vite';

import { Badge } from './Badge.tsx';

const meta = {
  title: 'UI/Badge',
  component: Badge,
  args: { variant: 'approved', children: 'Approved' },
  argTypes: { variant: { control: 'inline-radio', options: ['approved', 'rejected', 'comment', 'waiting', 'uncounted'] } },
} satisfies Meta<typeof Badge>;
export default meta;

type Story = StoryObj<typeof meta>;

export const Approved: Story = {};
export const Rejected: Story = { args: { variant: 'rejected', children: 'Rejected' } };
export const Comment: Story = { args: { variant: 'comment', children: 'Comment' } };
export const Waiting: Story = { args: { variant: 'waiting', children: 'Waiting' } };
export const Uncounted: Story = { args: { variant: 'uncounted', children: 'Does not count' } };

/** On the surface of a card or a dialog. */
export const OnASurface: Story = {
  render: () => (
    <div className="flex w-fit flex-wrap gap-2 rounded-xl bg-surface-high p-4">
      <Badge variant="approved">Approved</Badge>
      <Badge variant="rejected">Rejected</Badge>
      <Badge variant="comment">Comment</Badge>
      <Badge variant="waiting">Waiting</Badge>
      <Badge variant="uncounted">Does not count</Badge>
    </div>
  ),
};
