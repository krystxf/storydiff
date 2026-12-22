import type { Meta, StoryObj } from '@storybook/react-vite';

import { Button, ButtonLink, IconButton } from './Button.tsx';
import { CheckIcon, ChevronRightIcon } from './Icons.tsx';
import { Kbd } from './Kbd.tsx';

const meta = {
  title: 'UI/Button',
  component: Button,
  args: { children: 'Approve all' },
  argTypes: { variant: { control: 'inline-radio', options: ['primary', 'secondary', 'surface'] } },
} satisfies Meta<typeof Button>;
export default meta;

type Story = StoryObj<typeof meta>;

export const Secondary: Story = {};
export const Primary: Story = { args: { variant: 'primary', children: 'Submit review' } };
export const Disabled: Story = { args: { disabled: true } };
export const PrimaryDisabled: Story = { args: { variant: 'primary', disabled: true, children: 'Submit review' } };
/** Pressed by something else than the pointer: a key held down. */
export const Held: Story = { render: (args) => <Button {...args} data-held />, args: { children: 'Hold to see before' } };

export const WithIcon: Story = {
  args: {
    className: 'inline-flex items-center gap-2',
    children: (
      <>
        <CheckIcon className="size-4.5 fill-none stroke-current stroke-2" />
        Viewed
      </>
    ),
  },
};

export const WithKey: Story = {
  args: {
    className: 'inline-flex items-center gap-2',
    children: (
      <>
        Cancel <Kbd>esc</Kbd>
      </>
    ),
  },
};

export const Icon: StoryObj<typeof IconButton> = {
  args: { 'aria-label': 'Next story' },
  render: (args) => (
    <IconButton {...args}>
      <ChevronRightIcon />
    </IconButton>
  ),
};
export const IconDisabled: StoryObj<typeof IconButton> = { ...Icon, args: { 'aria-label': 'Next story', disabled: true } };

/** At its limit: off, but it keeps the focus. */
export const IconAriaDisabled: StoryObj<typeof IconButton> = { ...Icon, args: { 'aria-label': 'Next story', 'aria-disabled': true } };

/** The website's size, on a link. */
export const PrimaryLink: StoryObj<typeof ButtonLink> = {
  args: { variant: 'primary', href: '#set-it-up', children: 'Set it up' },
  render: (args) => <ButtonLink {...args} />,
};
export const SecondaryLink: StoryObj<typeof ButtonLink> = {
  ...PrimaryLink,
  args: { href: '#sample', children: 'Open the sample report' },
};
