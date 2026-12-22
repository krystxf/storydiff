import type { Meta, StoryObj } from '@storybook/react-vite';

import { Select } from './Select.tsx';

const FEW = ['Light', 'Dark'] as const;
const MANY = [
  'Light',
  'Dark',
  'High contrast light',
  'High contrast dark',
  'Sepia',
  'Solarized light',
  'Solarized dark',
  'Nord',
  'Forest',
  'Ocean',
  'Desert',
  'Print',
] as const;

type ThemeSelectProps = { options: readonly string[]; defaultOpen?: boolean };

const ThemeSelect = ({ options, defaultOpen }: ThemeSelectProps) => (
  <Select defaultValue={options[0]} defaultOpen={defaultOpen}>
    <Select.Trigger aria-label="Theme">
      <Select.Value />
    </Select.Trigger>
    <Select.Content aria-label="Theme">
      {options.map((option) => (
        <Select.Item key={option} value={option}>
          {option}
        </Select.Item>
      ))}
    </Select.Content>
  </Select>
);

const meta = {
  title: 'UI/Select',
  component: ThemeSelect,
  args: { options: FEW },
} satisfies Meta<typeof ThemeSelect>;
export default meta;

type Story = StoryObj<typeof meta>;

export const Closed: Story = {};
export const Open: Story = { args: { defaultOpen: true } };
export const ManyOptions: Story = { args: { options: MANY, defaultOpen: true } };
