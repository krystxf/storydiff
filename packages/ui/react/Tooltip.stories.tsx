import type { Meta, StoryObj } from '@storybook/react-vite';

import { IconButton } from './Button.tsx';
import { ChevronRightIcon } from './Icons.tsx';
import { Tooltip, TooltipProvider } from './Tooltip.tsx';

type TipProps = { text: string; defaultOpen?: boolean };

const ButtonWithTip = ({ text, defaultOpen }: TipProps) => (
  <TooltipProvider>
    <Tooltip defaultOpen={defaultOpen}>
      <Tooltip.Trigger asChild>
        <IconButton aria-label="Next story">
          <ChevronRightIcon />
        </IconButton>
      </Tooltip.Trigger>
      <Tooltip.Content>{text}</Tooltip.Content>
    </Tooltip>
  </TooltipProvider>
);

const meta = {
  title: 'UI/Tooltip',
  component: ButtonWithTip,
  args: { text: 'Next story' },
  parameters: { layout: 'centered' },
} satisfies Meta<typeof ButtonWithTip>;
export default meta;

type Story = StoryObj<typeof meta>;

export const Open: Story = { args: { defaultOpen: true } };
/** It wraps at 320 pixels. */
export const LongText: Story = {
  args: {
    defaultOpen: true,
    text: 'A live story can sit or render a little differently from its screenshot, so the highlight would not line up.',
  },
};
/** Point at the button: it shows after 350 ms. */
export const OnHover: Story = {};
