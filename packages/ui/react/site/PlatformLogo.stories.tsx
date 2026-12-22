import type { Meta, StoryObj } from '@storybook/react-vite';
import { siJetpackcompose, siNpm, siReact, siStorybook, siSwift } from 'simple-icons';

import { PlatformLogo } from './PlatformLogo.tsx';

/** At the size a docs page has it. */
const meta = {
  title: 'Site/PlatformLogo',
  component: PlatformLogo,
  args: { icon: siStorybook, shape: 'cookie', className: 'size-18' },
} satisfies Meta<typeof PlatformLogo>;
export default meta;

type Story = StoryObj<typeof meta>;

export const Web: Story = {};
/** A plate with the mark cut out: only the bird is white. */
export const IOS: Story = { args: { icon: siSwift, isCutout: true } };
export const Android: Story = { args: { icon: siJetpackcompose } };
/** White would not stand out on this blue, so the logo is dark. */
export const ReactNative: Story = { args: { icon: siReact } };
export const CLI: Story = { args: { icon: siNpm } };
