import type { Meta, StoryObj } from '@storybook/react-vite';

import { Wordmark, WordmarkLink } from './Wordmark.tsx';

const meta = {
  title: 'UI/Wordmark',
  component: Wordmark,
} satisfies Meta<typeof Wordmark>;
export default meta;

type Story = StoryObj<typeof meta>;

/** As the report's sidebar has it. */
export const Heading: Story = { args: { className: 'text-[28px]/[1.15] tracking-[-0.01em]' } };

/** As the website's header has it. Point at it: the blob turns. */
export const Link: StoryObj<typeof WordmarkLink> = {
  args: { href: '#home' },
  render: (args) => <WordmarkLink {...args} />,
};
