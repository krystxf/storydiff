import type { Preview } from '@storybook/react-vite';

// The `theme` global is what storydiff switches (globals=theme:<name>).
const preview: Preview = {
  globalTypes: {
    theme: { description: 'Color theme', toolbar: { items: ['light', 'dark'] } },
  },
  initialGlobals: { theme: 'light' },
  decorators: [
    (Story, context) => {
      const dark = context.globals.theme === 'dark';
      return (
        <div style={{ padding: 24, background: dark ? '#111111' : '#ffffff', color: dark ? '#ffffff' : '#111111' }}>
          <Story />
        </div>
      );
    },
  ],
};

export default preview;
