import type { Meta, StoryObj } from '@storybook/react-vite';
import type { ReactNode } from 'react';

import { IconButton } from './Button.tsx';
import { ChevronRightIcon } from './Icons.tsx';
import { Kbd } from './Kbd.tsx';
import { Tooltip, TooltipProvider } from './Tooltip.tsx';

type TipProps = { text: ReactNode; defaultOpen?: boolean };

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
/** With the keys that do the same. */
export const WithKeys: Story = {
  args: {
    defaultOpen: true,
    text: (
      <span className="flex items-center gap-2">
        Next story
        <Kbd>J</Kbd>
        <Kbd>↓</Kbd>
      </span>
    ),
  },
};
/** Point at the button: it shows after 350 ms. */
export const OnHover: Story = {};
