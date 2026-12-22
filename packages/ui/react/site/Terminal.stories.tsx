import type { Meta, StoryObj } from '@storybook/react-vite';

import { Terminal } from './Terminal.tsx';

const meta = {
  title: 'Site/Terminal',
  component: Terminal,
  args: {
    commands: [
      { comment: 'in the folder where you build Storybook', command: 'npx storydiff-cli' },
      { comment: 'or compare with another branch', command: 'npx storydiff-cli develop' },
    ],
  },
  decorators: (Story) => <div className="grid max-w-145">{Story()}</div>,
} satisfies Meta<typeof Terminal>;
export default meta;

type Story = StoryObj<typeof meta>;

/** As the home page has it. */
export const TwoCommands: Story = {};
export const OneCommand: Story = {
  args: { commands: [{ comment: 'in the folder where you build Storybook', command: 'npx storydiff-cli' }] },
};

/** On a phone: the lines do not wrap, the box scrolls. */
export const Narrow: Story = { decorators: (Story) => <div className="grid max-w-70">{Story()}</div> };
