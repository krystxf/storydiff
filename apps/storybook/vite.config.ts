// The build of the stories (Storybook's framework adds its own plugins to this).

import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';

import { themeAttribute } from './themeAttribute.ts';

export default defineConfig({
  plugins: [tailwindcss()],
  css: { postcss: { plugins: [themeAttribute()] } },
  // packages/ui renders with this app's React, the one Storybook renders with.
  resolve: { dedupe: ['react', 'react-dom'] },
});
