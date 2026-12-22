// Finds the JavaScript of the built site: what its pages load, and the files. astro.config.ts uses it.

import fs from 'node:fs';
import path from 'node:path';

import { listFiles, UNCHECKED_SOURCES } from './checkLinks.ts';

/** The files of the built site in `dist` that are its own: the sample report is a page of the viewer. */
const listSiteFiles = (dist: string): string[] =>
  listFiles(dist).filter((file) => {
    const relative = path.relative(dist, file).split(path.sep).join('/');
    return !UNCHECKED_SOURCES.some((prefix) => relative.startsWith(prefix));
  });

/** Every script a page runs or preloads, as "page: tag". Structured data (JSON-LD) is no script to run. */
export const findLoadedScripts = (dist: string): string[] =>
  listSiteFiles(dist)
    .filter((file) => file.endsWith('.html'))
    .flatMap((page) => {
      const html = fs.readFileSync(page, 'utf8');
      const tags = html.match(/<script\b[^>]*>|<link\b[^>]*\bmodulepreload\b[^>]*>|<astro-island\b[^>]*>/gi) ?? [];
      return tags.filter((tag) => !tag.includes('application/ld+json')).map((tag) => `${path.relative(dist, page)}: ${tag}`);
    });

export const listScriptFiles = (dist: string): string[] => listSiteFiles(dist).filter((file) => /\.m?js$/.test(file));
