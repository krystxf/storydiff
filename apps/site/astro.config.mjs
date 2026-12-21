import { defineConfig } from 'astro/config';

// Published to GitHub Pages as a project site: https://krystxf.github.io/storydiff/
export default defineConfig({
  site: 'https://krystxf.github.io',
  base: '/storydiff',
  trailingSlash: 'always',
});
