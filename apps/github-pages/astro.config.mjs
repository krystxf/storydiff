import sitemap from '@astrojs/sitemap';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'astro/config';

// Published to GitHub Pages as a project site: https://krystxf.github.io/storydiff/
export default defineConfig({
  site: 'https://krystxf.github.io',
  base: '/storydiff',
  trailingSlash: 'always',
  // sitemap-index.xml and sitemap-0.xml, listing every page. The sample report under /demo/ is a
  // static file, not a page, so it is not listed.
  integrations: [sitemap()],
  // Tailwind v4 runs as a Vite plugin; its theme is the shared design, in src/styles/global.css.
  vite: { plugins: [tailwindcss()] },
});
