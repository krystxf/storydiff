import type { Meta, StoryObj } from '@storybook/react-vite';
import { siJetpackcompose, siReact, siStorybook, siSwift } from 'simple-icons';

import { PlatformTile } from './PlatformTile.tsx';

/** The tiles of the home page. Point at one: it rounds off, and its blob grows. */
const meta = {
  title: 'Site/PlatformTile',
  component: PlatformTile,
  args: {
    href: '#web',
    title: 'Web Storybook',
    summary: 'Any Storybook that builds to static files, screenshotted in Chromium.',
    logo: { icon: siStorybook },
    shape: 'burst',
  },
  decorators: (Story) => <div className="grid max-w-70">{Story()}</div>,
} satisfies Meta<typeof PlatformTile>;
export default meta;

type Story = StoryObj<typeof meta>;

export const Web: Story = {};
export const IOS: Story = {
  args: {
    href: '#ios',
    title: 'SwiftUI on iOS',
    summary: 'SwiftUI views on an iOS simulator, with the Storydiff Swift package.',
    logo: { icon: siSwift, isCutout: true },
    shape: 'clover',
  },
};
export const Android: Story = {
  args: {
    href: '#android',
    title: 'Jetpack Compose',
    summary: 'Composables on an Android emulator, with the Storydiff Kotlin libraries.',
    logo: { icon: siJetpackcompose },
    shape: 'flower',
  },
};
export const ReactNative: Story = {
  args: {
    href: '#react-native',
    title: 'React Native Storybook',
    summary: 'React Native Storybook on an iOS simulator and an Android emulator.',
    logo: { icon: siReact },
    shape: 'cookie',
  },
};
