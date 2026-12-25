// Finds the links of the built site that lead nowhere: a page, a file or a #hash on a page that
// the build did not make. Links to other sites are not followed. The build runs it when it is
// done (astro.config.ts) and fails on what it finds; it also runs on its own:
//
//   node scripts/checkLinks.ts [dist]

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/** Where the site is published, as astro.config.ts says. */
type Site = {
  /** "https://krystxf.github.io" */
  origin: string;
  /** "/storydiff" */
  base: string;
};

/** The sample report is a page of the viewer, not of the site: links into it are checked, its own are not. */
export const UNCHECKED_SOURCES = ['demo/'];

export const listFiles = (dir: string): string[] =>
  fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .flatMap((entry) => (entry.isFile() ? [path.join(entry.parentPath, entry.name)] : []));

const decodeEntities = (text: string): string =>
  text
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&#x([\da-f]+);/gi, (_, code: string) => String.fromCodePoint(Number.parseInt(code, 16)))
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');

const idsCache = new Map<string, ReadonlySet<string>>();
const getIds = (file: string): ReadonlySet<string> => {
  let ids = idsCache.get(file);
  if (!ids) {
    const html = fs.readFileSync(file, 'utf8');
    ids = new Set([...html.matchAll(/\s(?:id|name)="([^"]*)"/g)].map(([, id = '']) => decodeEntities(id)));
    idsCache.set(file, ids);
  }
  return ids;
};

/** The file a path of the site is served from, or undefined. */
const findFile = (dist: string, sitePath: string): string | undefined => {
  const file = path.join(dist, sitePath);
  const candidates = sitePath.endsWith('/') ? [path.join(file, 'index.html')] : [file, path.join(file, 'index.html')];
  return candidates.find((candidate) => fs.existsSync(candidate) && fs.statSync(candidate).isFile());
};

/** Why a link is broken, or undefined when it leads somewhere. */
type Source = {
  dist: string;
  site: Site;
  /** The page the link is on, a file in dist. */
  page: string;
};
const checkLink = (link: string, { dist, site, page }: Source): string | undefined => {
  let url = link;
  const siteRoot = `${site.origin}${site.base}/`;
  if (url.startsWith(siteRoot)) url = url.slice(site.origin.length);
  else if (/^([a-z][a-z\d+.-]*:|\/\/)/i.test(url)) return undefined; // another site, mailto:, data:
  const [withoutHash = '', rawHash] = url.split('#', 2);
  const [target] = withoutHash.split('?');
  const pageUrl = `${site.base}/${path.relative(dist, page).split(path.sep).join('/')}`;
  let file: string | undefined = page;
  if (target) {
    const resolved = new URL(target, `https://site${pageUrl}`).pathname;
    if (!resolved.startsWith(`${site.base}/`)) return `${resolved} is outside the site's base path ${site.base}/`;
    file = findFile(dist, decodeURIComponent(resolved.slice(site.base.length)));
    if (!file) return `no page or file at ${resolved}`;
  }
  if (!rawHash) return undefined;
  const hash = decodeURIComponent(rawHash);
  if (!file.endsWith('.html')) return `#${hash} on a file that is not a page`;
  return getIds(file).has(hash) ? undefined : `no id "${hash}" on ${path.relative(dist, file)}`;
};

/** Every broken link of the built site in `dist`, as "page: link (why)". */
export const findBrokenLinks = (dist: string, site: Site): string[] => {
  const problems: string[] = [];
  const pages = listFiles(dist).filter((file) => file.endsWith('.html'));
  if (pages.length === 0) return [`no pages in ${dist}`];
  for (const page of pages) {
    const relative = path.relative(dist, page).split(path.sep).join('/');
    if (UNCHECKED_SOURCES.some((prefix) => relative.startsWith(prefix))) continue;
    const html = fs.readFileSync(page, 'utf8');
    for (const [, attribute = ''] of html.matchAll(/\s(?:href|src)="([^"]*)"/g)) {
      const link = decodeEntities(attribute);
      const problem = checkLink(link, { dist, site, page });
      if (problem) problems.push(`${relative}: ${link} (${problem})`);
    }
  }
  return problems;
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dist = path.resolve(process.argv[2] ?? path.join(import.meta.dirname, '..', 'dist'));
  const problems = findBrokenLinks(dist, { origin: 'https://krystxf.github.io', base: '/storydiff' });
  for (const problem of problems) console.error(`broken link: ${problem}`);
  console.log(problems.length ? `${problems.length} broken link(s)` : 'No broken links.');
  process.exitCode = problems.length ? 1 : 0;
}
