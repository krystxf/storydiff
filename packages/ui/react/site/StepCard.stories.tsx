import type { Meta, StoryObj } from '@storybook/react-vite';

import { StepCard } from './StepCard.tsx';

/** The three steps of the home page. */
const meta = {
  title: 'Site/StepCard',
  component: StepCard,
  args: {
    number: 1,
    title: 'You push',
    badgeShape: 'threeSided',
    children: 'The action builds Storybook for your branch and for the base branch, and screenshots every story in each theme.',
  },
  argTypes: { badgeShape: { control: 'inline-radio', options: ['threeSided', 'fiveSided', 'eightSided'] } },
  decorators: (Story) => <ol className="grid max-w-95">{Story()}</ol>,
} satisfies Meta<typeof StepCard>;
export default meta;

type Story = StoryObj<typeof meta>;

export const ThreeSided: Story = {};
export const FiveSided: Story = {
  args: {
    number: 2,
    title: 'One comment shows the changes',
    badgeShape: 'fiveSided',
    children: 'Before, after and the difference for each changed story. The comment updates on every push.',
  },
};
export const EightSided: Story = {
  args: {
    number: 3,
    title: 'Someone approves',
    badgeShape: 'eightSided',
    children: (
      <>
        A maintainer comments <code className="rounded-xs bg-surface-high px-1.5 py-0.5 text-[0.88em]">approve changes UI/Button</code>. The
        check turns green. Deleting the comment takes the approval back.
      </>
    ),
  },
};
