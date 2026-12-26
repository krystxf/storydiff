// The documentation pages are the repository's READMEs, so there is one place to edit them.

import fs from 'node:fs';
import path from 'node:path';

import { createMarkdownProcessor } from '@astrojs/markdown-remark';
import rehypeRaw from 'rehype-raw';

import type { PlatformSlug } from './icons';
import { addProseClasses, promoteHeadings } from './prose';

const REPO_ROOT = path.resolve(process.cwd(), '..', '..');
const GITHUB_URL = 'https://github.com/krystxf/storydiff';

export type Doc = {
  slug: PlatformSlug;
  /** Short name, for navigation. */
  name: string;
  title: string;
  summary: string;
  /** The folder the README is in, relative to the repository root. */
  dir: string;
  /** Whether it is one of the places the action runs, shown as a tile on the home page. */
  isPlatform: boolean;
  /** Show only this section of the README (its `## ` heading). */
  only?: string;
  /** Leave these sections out, because they have a page of their own. */
  without?: readonly string[];
};

const CLI_SECTION = 'Local preview';
const REACT_NATIVE_SECTION = 'React Native stories';

export const docs = [
  {
    slug: 'web',
    name: 'Web',
    title: 'Web Storybook',
    summary: 'Any Storybook that builds to static files, screenshotted in Chromium.',
    dir: '',
    isPlatform: true,
    without: [CLI_SECTION, REACT_NATIVE_SECTION],
  },
  {
    slug: 'ios',
    name: 'iOS',
    title: 'SwiftUI on iOS',
    summary: 'SwiftUI views on an iOS simulator, with the Storydiff Swift package.',
    dir: 'actions/ios',
    isPlatform: true,
  },
  {
    slug: 'android',
    name: 'Android',
    title: 'Jetpack Compose',
    summary: 'Composables on an Android emulator, with the Storydiff Kotlin libraries.',
    dir: 'actions/android',
    isPlatform: true,
  },
  {
    slug: 'react-native',
    name: 'React Native',
    title: 'React Native Storybook',
    summary: 'React Native Storybook on an iOS simulator and an Android emulator.',
    dir: '',
    isPlatform: true,
    only: REACT_NATIVE_SECTION,
  },
  {
    slug: 'cli',
    name: 'CLI',
    title: 'The storydiff CLI',
    summary: 'The same comparison on your machine, before you push: npx storydiff-cli.',
    dir: '',
    isPlatform: false,
    only: CLI_SECTION,
  },
] as const satisfies readonly Doc[];

/** Split a README into what comes before the first `## ` heading and the sections after it. */
const splitSections = (markdown: string): { intro: string; parts: { heading: string; body: string }[] } => {
  const [intro = '', ...rest] = markdown.split(/^## /m);
  return {
    intro,
    parts: rest.map((part) => ({ heading: part.slice(0, part.indexOf('\n')).trim(), body: part.slice(part.indexOf('\n') + 1) })),
  };
};

/**
 * Code blocks in GitHub's colors, light or dark with the page (the dark ones in global.css). Not
 * Shiki's default github-dark: its comments, which carry instructions in the YAML, are 3.05:1 on
 * its background. These themes' comments are 4.55:1 (light) and 6.15:1 (dark), and every other
 * token more.
 */
const shikiConfig = { themes: { light: 'github-light-default', dark: 'github-dark-default' }, defaultColor: 'light' } as const;
// NOTE: rehype-raw parses the HTML written in the READMEs (<kbd>) so that it gets classes too.
const processor = await createMarkdownProcessor({ gfm: true, shikiConfig, rehypePlugins: [rehypeRaw, () => addProseClasses] });
/** For one section of a README shown as a page: its headings move up a level, under the page's h1. */
const sectionProcessor = await createMarkdownProcessor({
  gfm: true,
  shikiConfig,
  rehypePlugins: [rehypeRaw, () => addProseClasses, () => promoteHeadings],
});

/** The README's markdown that a page shows: one section, or all of it but some. */
const pageMarkdown = (doc: Doc): string => {
  const readme = fs.readFileSync(path.join(REPO_ROOT, doc.dir, 'README.md'), 'utf8').replace(/^# .*\n/, '');
  const { intro, parts } = splitSections(readme);
  if (doc.only) {
    const part = parts.find((p) => p.heading === doc.only);
    if (!part) throw new Error(`${doc.dir || '.'}/README.md has no "## ${doc.only}" section for the ${doc.slug} page`);
    return part.body;
  }
  const kept = parts.filter((p) => !doc.without?.includes(p.heading));
  if (doc.without && kept.length !== parts.length - doc.without.length)
    throw new Error(`A section left out of the ${doc.slug} page is missing from its README`);
  return intro + kept.map((p) => `## ${p.heading}\n${p.body}`).join('');
};

/** Each page's HTML before its links are rewritten, rendered once however often it is asked for. */
const renderedPages = new Map<string, Promise<string>>();
const renderPage = (doc: Doc): Promise<string> => {
  let page = renderedPages.get(doc.slug);
  if (!page) {
    page = (async () => (await (doc.only ? sectionProcessor : processor).render(pageMarkdown(doc))).code)();
    renderedPages.set(doc.slug, page);
  }
  return page;
};

/** The id GitHub gives a heading, as in a link to it: "Local preview" is #local-preview. */
const headingId = (heading: string): string =>
  heading
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .trim()
    .replace(/\s/g, '-');

/** The ids on each page, which a link's #hash can point at. */
const getPageIds = async (): Promise<ReadonlyMap<string, ReadonlySet<string>>> =>
  new Map(
    await Promise.all(
      docs.map(
        async (doc: Doc) => [doc.slug, new Set([...(await renderPage(doc)).matchAll(/\sid="([^"]+)"/g)].map(([, id = '']) => id))] as const,
      ),
    ),
  );

/**
 * Where a link in a README should lead on the site. A README can be split over several pages
 * (the CLI's section of the root README has its own), so a #hash leads to the page that has that
 * heading, which is not always the page the link is on or the one its file maps to.
 */
type LinkContext = {
  /** The page the link is on. */
  doc: Doc;
  base: string;
  pageIds: ReadonlyMap<string, ReadonlySet<string>>;
};
const resolveLink = (href: string, { doc, base, pageIds }: LinkContext): string => {
  if (/^([a-z]+:|\/\/)/i.test(href)) return href;
  const [target, hash = ''] = href.split('#');
  let page: Doc | undefined = doc;
  let resolved = '';
  if (target) {
    resolved = path.posix.normalize(path.posix.join(doc.dir, target)).replace(/\/$/, '');
    page = docs.find(
      (d: Doc) => !d.only && (d.dir === (resolved === '.' ? '' : resolved) || `${d.dir ? `${d.dir}/` : ''}README.md` === resolved),
    );
  }
  if (!page) {
    const kind = path.posix.extname(resolved) ? 'blob' : 'tree';
    return `${GITHUB_URL}/${kind}/main/${resolved}${hash ? `#${hash}` : ''}`;
  }
  // A page that shows one section starts with it, so a link to that section's heading is a link to the page.
  const sectionPage = docs.find((d: Doc) => d.dir === page.dir && d.only && headingId(d.only) === hash);
  if (!hash || sectionPage) return `${base}/docs/${(sectionPage ?? page).slug}/`;
  const holder = pageIds.get(page.slug)?.has(hash)
    ? page
    : (docs.find((d: Doc) => d.dir === page.dir && pageIds.get(d.slug)?.has(hash)) ?? page);
  return holder === doc ? `#${hash}` : `${base}/docs/${holder.slug}/#${hash}`;
};

/** The README as HTML: without its title (the page has one) and with links that work here. */
export const renderDoc = async (doc: Doc, base: string): Promise<string> => {
  const [code, pageIds] = await Promise.all([renderPage(doc), getPageIds()]);
  return code.replace(/(href|src)="([^"]+)"/g, (_, attr: string, url: string) => `${attr}="${resolveLink(url, { doc, base, pageIds })}"`);
};
