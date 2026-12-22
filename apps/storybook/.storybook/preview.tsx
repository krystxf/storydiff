import './preview.css';
import type { Preview } from '@storybook/react-vite';
import { shapes } from '@storydiff/ui/shapes.ts';
import { useLayoutEffect, type ReactNode } from 'react';

// The page sets the shapes, as the report and the website do: the components only name them.
Object.entries(shapes).forEach(([name, value]) => document.documentElement.style.setProperty(`--shape-${name}`, value));

type ThemeProps = { theme: string; children: ReactNode };

/** Puts the toolbar's theme on the page, where the dark tokens look for it (themeAttribute.ts). */
const Theme = ({ theme, children }: ThemeProps) => {
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.style.colorScheme = theme;
  }, [theme]);
  return children;
};

const preview: Preview = {
  globalTypes: {
    theme: { description: 'Color theme', toolbar: { title: 'Theme', icon: 'mirror', items: ['light', 'dark'], dynamicTitle: true } },
  },
  initialGlobals: { theme: 'light' },
  decorators: [
    (Story, { globals }) => (
      <Theme theme={globals.theme === 'dark' ? 'dark' : 'light'}>
        <Story />
      </Theme>
    ),
  ],
};

export default preview;
