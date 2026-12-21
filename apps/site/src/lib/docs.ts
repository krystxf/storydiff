// The documentation pages are the repository's READMEs, so there is one place to edit them.
import fs from 'node:fs';
import path from 'node:path';
import { createMarkdownProcessor } from '@astrojs/markdown-remark';

const repo = path.resolve(process.cwd(), '..', '..');
const GITHUB = 'https://github.com/krystxf/storydiff';

export interface Doc {
  slug: string;
  /** Short name, for navigation. */
  name: string;
  title: string;
  summary: string;
  /** The folder the README is in, relative to the repository root. */
  dir: string;
}

export const docs: Doc[] = [
  { slug: 'web', name: 'Web', title: 'Web Storybook', summary: 'Any Storybook that builds to static files, screenshotted in Chromium.', dir: '' },
  { slug: 'ios', name: 'iOS', title: 'SwiftUI on iOS', summary: 'SwiftUI views on an iOS simulator, with the Storydiff Swift package.', dir: 'ios' },
  { slug: 'android', name: 'Android', title: 'Jetpack Compose', summary: 'Composables on an Android emulator, with the Storydiff Kotlin libraries.', dir: 'android' },
  { slug: 'react-native', name: 'React Native', title: 'React Native Storybook', summary: 'React Native Storybook on an iOS simulator and an Android emulator.', dir: 'react-native' },
];

const processor = await createMarkdownProcessor({ gfm: true });

/** Where a relative link in a README should lead on the site. */
function resolveLink(href: string, doc: Doc, base: string): string {
  if (/^([a-z]+:|#|\/\/)/i.test(href)) return href;
  const [target, hash = ''] = href.split('#');
  const resolved = path.posix.normalize(path.posix.join(doc.dir, target)).replace(/\/$/, '');
  const page = docs.find((d) => d.dir === (resolved === '.' ? '' : resolved) || `${d.dir ? `${d.dir}/` : ''}README.md` === resolved);
  if (page) return `${base}/docs/${page.slug}/${hash ? `#${hash}` : ''}`;
  const kind = path.posix.extname(resolved) ? 'blob' : 'tree';
  return `${GITHUB}/${kind}/main/${resolved}${hash ? `#${hash}` : ''}`;
}

/** The README as HTML: without its title (the page has one) and with links that work here. */
export async function renderDoc(doc: Doc, base: string): Promise<string> {
  const markdown = fs.readFileSync(path.join(repo, doc.dir, 'README.md'), 'utf8').replace(/^# .*\n/, '');
  const { code } = await processor.render(markdown);
  return code.replace(/(href|src)="([^"]+)"/g, (_, attr: string, url: string) => `${attr}="${resolveLink(url, doc, base)}"`);
}
