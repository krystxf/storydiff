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

export const docs = [
  {
    slug: 'web',
    name: 'Web',
    title: 'Web Storybook',
    summary: 'Any Storybook that builds to static files, screenshotted in Chromium.',
    dir: '',
    isPlatform: true,
    without: [CLI_SECTION],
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
    dir: 'actions/react-native',
    isPlatform: true,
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
  const [intro, ...rest] = markdown.split(/^## /m);
  return {
    intro,
    parts: rest.map((part) => ({ heading: part.slice(0, part.indexOf('\n')).trim(), body: part.slice(part.indexOf('\n') + 1) })),
  };
};

// NOTE: rehype-raw parses the HTML written in the READMEs (<kbd>) so that it gets classes too.
const processor = await createMarkdownProcessor({ gfm: true, rehypePlugins: [rehypeRaw, () => addProseClasses] });
/** For one section of a README shown as a page: its headings move up a level, under the page's h1. */
const sectionProcessor = await createMarkdownProcessor({
  gfm: true,
  rehypePlugins: [rehypeRaw, () => addProseClasses, () => promoteHeadings],
});

/** Where a relative link in a README should lead on the site. */
const resolveLink = (href: string, doc: Doc, base: string): string => {
  if (/^([a-z]+:|#|\/\/)/i.test(href)) return href;
  const [target, hash = ''] = href.split('#');
  const resolved = path.posix.normalize(path.posix.join(doc.dir, target)).replace(/\/$/, '');
  const page = docs.find(
    (d: Doc) => !d.only && (d.dir === (resolved === '.' ? '' : resolved) || `${d.dir ? `${d.dir}/` : ''}README.md` === resolved),
  );
  if (page) return `${base}/docs/${page.slug}/${hash ? `#${hash}` : ''}`;
  const kind = path.posix.extname(resolved) ? 'blob' : 'tree';
  return `${GITHUB_URL}/${kind}/main/${resolved}${hash ? `#${hash}` : ''}`;
};

/** The README as HTML: without its title (the page has one) and with links that work here. */
export const renderDoc = async (doc: Doc, base: string): Promise<string> => {
  const readme = fs.readFileSync(path.join(REPO_ROOT, doc.dir, 'README.md'), 'utf8').replace(/^# .*\n/, '');
  const { intro, parts } = splitSections(readme);
  let markdown: string;
  if (doc.only) {
    const part = parts.find((p) => p.heading === doc.only);
    if (!part) throw new Error(`${doc.dir || '.'}/README.md has no "## ${doc.only}" section for the ${doc.slug} page`);
    markdown = part.body;
  } else {
    const kept = parts.filter((p) => !doc.without?.includes(p.heading));
    if (doc.without && kept.length !== parts.length - doc.without.length)
      throw new Error(`A section left out of the ${doc.slug} page is missing from its README`);
    markdown = intro + kept.map((p) => `## ${p.heading}\n${p.body}`).join('');
  }
  const { code } = await (doc.only ? sectionProcessor : processor).render(markdown);
  return code.replace(/(href|src)="([^"]+)"/g, (_, attr: string, url: string) => `${attr}="${resolveLink(url, doc, base)}"`);
};
