import type { Meta, StoryObj } from '@storybook/react-vite';

import { A11yIcon, DiffIcon } from './Icons.tsx';
import { Toggle } from './Toggle.tsx';

const meta = {
  title: 'UI/Toggle',
  component: Toggle,
  // Its look comes from the caller; this is the one the report gives it.
  args: { className: 'icon-button', 'aria-label': 'Accessibility issues', children: <A11yIcon /> },
} satisfies Meta<typeof Toggle>;
export default meta;

type Story = StoryObj<typeof meta>;

export const Off: Story = {};
export const On: Story = { args: { defaultPressed: true } };
export const Disabled: Story = { args: { disabled: true } };
export const OnWithAnotherIcon: Story = {
  args: { defaultPressed: true, 'aria-label': 'Show the changed pixels', children: <DiffIcon /> },
};
