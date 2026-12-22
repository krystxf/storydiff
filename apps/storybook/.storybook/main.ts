import type { StorybookConfig } from '@storybook/react-vite';

const config: StorybookConfig = {
  // The stories are next to the components they show.
  stories: ['../../../packages/ui/react/**/*.stories.tsx'],
  framework: '@storybook/react-vite',
  core: { disableTelemetry: true },
};

export default config;
