// The build of the stories (Storybook's framework adds its own plugins to this).

import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';

import { themeAttribute } from './themeAttribute.ts';

export default defineConfig({
  plugins: [tailwindcss()],
  css: { postcss: { plugins: [themeAttribute()] } },
  // packages/ui renders with this app's React, the one Storybook renders with, and its stories take
  // the platforms' logos from here: as a dependency of packages/ui they would be installed with the viewer.
  resolve: { dedupe: ['react', 'react-dom', 'simple-icons'] },
});
