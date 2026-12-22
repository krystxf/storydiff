import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

import sitemap from '@astrojs/sitemap';
import tailwindcss from '@tailwindcss/vite';
import type { AstroIntegration } from 'astro';
import { defineConfig } from 'astro/config';

import { findBrokenLinks } from './scripts/checkLinks.ts';

/** Fails the build when a page links to a page, file or #hash of the site that does not exist. */
const linkCheck = (): AstroIntegration => {
  let site = { origin: '', base: '' };
  return {
    name: 'storydiff:link-check',
    hooks: {
      'astro:config:done': ({ config }) => {
        site = { origin: new URL(config.site ?? 'https://example.invalid').origin, base: config.base.replace(/\/$/, '') };
      },
      'astro:build:done': ({ dir, logger }) => {
        const problems = findBrokenLinks(fileURLToPath(dir), site);
        for (const problem of problems) logger.error(`broken link: ${problem}`);
        if (problems.length > 0) throw new Error(`${problems.length} broken link(s) in the built site; see above.`);
        logger.info('No broken links.');
      },
    },
  };
};

/**
 * Stops a build without the sample report, which the home page embeds and which `astro build` does
 * not make: the `demo` task does (turbo runs it before the build: pnpm site:build).
 */
const demoCheck = (): AstroIntegration => ({
  name: 'storydiff:demo-check',
  hooks: {
    'astro:config:setup': ({ command, config }) => {
      if (command !== 'build') return;
      const report = new URL('demo/index.html', config.publicDir);
      if (!fs.existsSync(report))
        throw new Error(
          `The sample report ${fileURLToPath(report)} is missing, so the home page would embed nothing. Build the site with ` +
            '`pnpm site:build`, or make the report first: `pnpm --filter @storydiff/github-pages run demo`.',
        );
    },
  },
});

// Published to GitHub Pages as a project site: https://krystxf.github.io/storydiff/
export default defineConfig({
  site: 'https://krystxf.github.io',
  base: '/storydiff',
  trailingSlash: 'always',
  // sitemap-index.xml and sitemap-0.xml, listing every page. The sample report under /demo/ is a
  // static file, not a page, so it is not listed.
  integrations: [demoCheck(), sitemap(), linkCheck()],
  // Tailwind v4 runs as a Vite plugin; its theme is the shared design, in src/styles/global.css.
  vite: { plugins: [tailwindcss()] },
});
