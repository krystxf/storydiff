import type { Meta, StoryObj } from '@storybook/react-vite';

import { DiffIcon, FlashIcon, FocusIcon } from './Icons.tsx';
import { ToggleGroup } from './ToggleGroup.tsx';

const MODES = ['2 up', '1 up', 'Swipe', 'Overlay'] as const;

type ModesProps = { chosen?: string };

const Modes = ({ chosen }: ModesProps) => (
  <ToggleGroup type="single" variant="segmented" aria-label="How to compare" defaultValue={chosen}>
    {MODES.map((mode) => (
      <ToggleGroup.Item key={mode} value={mode}>
        {mode}
      </ToggleGroup.Item>
    ))}
  </ToggleGroup>
);

const meta = {
  title: 'UI/ToggleGroup',
  component: Modes,
  argTypes: { chosen: { control: 'select', options: MODES } },
} satisfies Meta<typeof Modes>;
export default meta;

type Story = StoryObj<typeof meta>;

export const FirstChosen: Story = { args: { chosen: '2 up' } };
export const MiddleChosen: Story = { args: { chosen: 'Swipe' } };
export const NoneChosen: Story = {};
/** Without a variant its items are Toggles. */
export const Icons: Story = {
  render: () => (
    <ToggleGroup type="single" aria-label="Highlight" defaultValue="focus">
      <ToggleGroup.Item value="diff" aria-label="Differences">
        <DiffIcon />
      </ToggleGroup.Item>
      <ToggleGroup.Item value="focus" aria-label="Focus">
        <FocusIcon />
      </ToggleGroup.Item>
      <ToggleGroup.Item value="flash" aria-label="Flash">
        <FlashIcon />
      </ToggleGroup.Item>
    </ToggleGroup>
  ),
};
