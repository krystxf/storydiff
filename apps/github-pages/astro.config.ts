import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

import react from '@astrojs/react';
import sitemap from '@astrojs/sitemap';
import tailwindcss from '@tailwindcss/vite';
import type { AstroIntegration } from 'astro';
import { defineConfig } from 'astro/config';

import { findBrokenLinks } from './scripts/checkLinks.ts';
import { findLoadedScripts, listScriptFiles } from './scripts/checkScripts.ts';
import { findMissingSources } from './scripts/checkSources.ts';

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

/** Fails the build when the site uses a shared component whose file no @source of global.css names. */
const sourceCheck = (): AstroIntegration => ({
  name: 'storydiff:source-check',
  hooks: {
    'astro:build:start': () => {
      const missing = findMissingSources(
        fileURLToPath(new URL('src', import.meta.url)),
        fileURLToPath(new URL('src/styles/global.css', import.meta.url)),
      );
      if (missing.length > 0)
        throw new Error(`Add to the @source list of src/styles/global.css, or the site has no styles for them: ${missing.join(', ')}`);
    },
  },
});

/**
 * Keeps JavaScript out of the site. React only renders HTML here, at build time, but its integration
 * still writes the 220 KB script that would run it in the browser, which no page loads: it is removed.
 * A page that does load a script (a `client:` directive, a <script>) fails the build.
 */
const noScripts = (): AstroIntegration => ({
  name: 'storydiff:no-scripts',
  hooks: {
    'astro:build:done': ({ dir, logger }) => {
      const dist = fileURLToPath(dir);
      const loaded = findLoadedScripts(dist);
      for (const script of loaded) logger.error(`script: ${script}`);
      if (loaded.length > 0) throw new Error('The site ships no JavaScript, but a page has some; see above.');
      for (const file of listScriptFiles(dist)) {
        fs.rmSync(file);
        logger.info(`Removed ${file.slice(dist.length)}, which no page loads.`);
      }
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
  integrations: [demoCheck(), sourceCheck(), react(), sitemap(), noScripts(), linkCheck()],
  // Tailwind v4 runs as a Vite plugin; its theme is the shared design, in src/styles/global.css.
  vite: { plugins: [tailwindcss()] },
});
