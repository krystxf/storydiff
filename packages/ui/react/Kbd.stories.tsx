import type { Meta, StoryObj } from '@storybook/react-vite';

import { Kbd, KbdGroup } from './Kbd.tsx';

const meta = {
  title: 'UI/Kbd',
  component: Kbd,
  args: { children: '⌘K' },
  argTypes: { size: { control: 'inline-radio', options: ['small', 'large'] } },
} satisfies Meta<typeof Kbd>;
export default meta;

type Story = StoryObj<typeof meta>;

export const Small: Story = {};

/** In the text of a page. */
export const Large: Story = {
  args: { size: 'large' },
  render: (args) => (
    <p className="text-note">
      Press <Kbd {...args} /> for the command menu.
    </p>
  ),
};

export const Several: Story = {
  render: () => (
    <div className="flex">
      <KbdGroup>
        <Kbd>⇧</Kbd>
        <Kbd>↑</Kbd>
        <Kbd>esc</Kbd>
      </KbdGroup>
    </div>
  ),
};
