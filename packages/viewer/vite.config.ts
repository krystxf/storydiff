// Builds the viewer into what packages/cli inlines into every report: one script (viewer.js), one
// stylesheet (viewer.css) and the page around them (report.html, with __TITLE__, __CSS__, __JS__ and
// __DATA__ to fill), and the licences of the packages bundled in them (THIRD-PARTY-NOTICES.txt). No chunks, no hashes, no assets of its own: the output is the same on every
// machine, so the copy committed in packages/cli/viewer can be checked against a fresh build.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';
import ui from '../ui/package.json' with { type: 'json' };

const OUT_DIR = path.resolve(import.meta.dirname, '..', 'cli', 'viewer');
const SHELL = path.resolve(import.meta.dirname, 'report.html');

/** What must never be in the inlined script or stylesheet: it would end their element early. */
const FORBIDDEN = [
  { file: 'viewer.js', text: '</script', why: 'it would close the inlined <script>' },
  { file: 'viewer.js', text: '<!--', why: 'it changes how the browser reads an inlined <script>' },
  { file: 'viewer.css', text: '</style', why: 'it would close the inlined <style>' },
] as const;

/** Adds the page around the bundle, and refuses a bundle that could not be inlined as it is. */
const reportShell = (): Plugin => ({
  name: 'storydiff-report-shell',
  apply: 'build',
  generateBundle(_options, bundle) {
    this.emitFile({ type: 'asset', fileName: 'report.html', source: fs.readFileSync(SHELL, 'utf8') });
    FORBIDDEN.forEach(({ file, text, why }) => {
      const output = bundle[file];
      const source = output?.type === 'chunk' ? output.code : output?.type === 'asset' ? String(output.source) : '';
      if (source.toLowerCase().includes(text)) this.error(`${file} contains "${text}": ${why}`);
    });
  },
});

const NOTICES = 'THIRD-PARTY-NOTICES.txt';
/** The first line of viewer.js: minified, the bundled packages lose their own licence comments. */
const BANNER = `/*! storydiff report viewer. It bundles third-party code under its own licences: see ${NOTICES} */`;
/** The packages the stylesheet takes code from (Vite does not say which modules a stylesheet has). */
const STYLESHEET_PACKAGES = ['tailwindcss'];
const LICENCE_FILE = /^licen[cs]e(\.(md|txt))?$/i;

type Notice = { name: string; version: string; license: string; text: string };

/** The package a module of node_modules belongs to: its folder, from the last node_modules on the path. */
const getPackageDir = (id: string): string | null => {
  const at = id.replace(/\\/g, '/').lastIndexOf('/node_modules/');
  if (at < 0) return null;
  const rest = id.slice(at + '/node_modules/'.length).split('/');
  const name = rest[0]?.startsWith('@') ? rest.slice(0, 2).join('/') : rest[0];
  return name ? id.slice(0, at + '/node_modules/'.length) + name : null;
};

/** A package's name, version and licence, from its package.json. */
const readManifest = (dir: string): Omit<Notice, 'text'> => {
  const manifest: unknown = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  const field = (key: string): string => {
    const value = typeof manifest === 'object' && manifest && key in manifest ? (manifest as Record<string, unknown>)[key] : null;
    if (typeof value !== 'string') throw new Error(`${dir}/package.json has no ${key}`);
    return value;
  };
  return { name: field('name'), version: field('version'), license: field('license') };
};

const readNotice = (dir: string): Notice => {
  const { name, version, license } = readManifest(dir);
  const file = fs
    .readdirSync(dir)
    .sort()
    .find((entry) => LICENCE_FILE.test(entry));
  if (!file) throw new Error(`${name} has no licence file to put in ${NOTICES}`);
  return {
    name,
    version,
    license,
    text: fs.readFileSync(path.join(dir, file), 'utf8').replace(/\r\n/g, '\n').trim(),
  };
};

/** Writes THIRD-PARTY-NOTICES.txt next to the bundle: the licence of each package bundled in it. The same on
 *  every machine (sorted, no dates, no paths), as the rest of the output. */
const thirdPartyNotices = (): Plugin => ({
  name: 'storydiff-third-party-notices',
  apply: 'build',
  generateBundle(_options, bundle) {
    const dirs = new Set<string>();
    Object.values(bundle).forEach((output) => {
      if (output.type !== 'chunk') return;
      Object.entries(output.modules).forEach(([id, module]) => {
        const dir = module.renderedLength ? getPackageDir(id) : null;
        if (dir) dirs.add(dir);
      });
    });
    const require = createRequire(import.meta.url);
    STYLESHEET_PACKAGES.forEach((name) => dirs.add(path.dirname(require.resolve(`${name}/package.json`))));
    const notices = [...new Map([...dirs].map(readNotice).map((notice) => [notice.name, notice])).values()].sort((a, b) =>
      a.name.localeCompare(b.name, 'en'),
    );
    const source = [
      'The storydiff report viewer (viewer.js and viewer.css) contains code from the packages below.',
      'Their licences follow.',
      '',
      ...notices.map(({ name, version, license }) => `- ${name} ${version} (${license})`),
      ...notices.flatMap(({ name, version, text }) => ['', '', `${'='.repeat(78)}`, `${name} ${version}`, `${'='.repeat(78)}`, '', text]),
      '',
    ].join('\n');
    this.emitFile({ type: 'asset', fileName: NOTICES, source });
    // NOTE: here, after the minifier, which would drop it (the output's banner option does not reach a library build).
    const script = bundle['viewer.js'];
    if (script?.type === 'chunk') script.code = `${BANNER}\n${script.code}`;
  },
});

export default defineConfig(({ command }) => ({
  plugins: [react(), tailwindcss(), reportShell(), thirdPartyNotices()],
  // The peer dependencies of packages/ui (React, Radix) come from the viewer, so there is one copy of each.
  resolve: { dedupe: Object.keys(ui.peerDependencies) },
  // NOTE: a library build does not set it; React needs it for its production build. The dev server keeps
  // React's development build (its warnings, and the hot reload).
  define: command === 'build' ? { 'process.env.NODE_ENV': JSON.stringify('production') } : {},
  build: {
    outDir: OUT_DIR,
    emptyOutDir: true,
    target: 'es2022',
    cssCodeSplit: false,
    assetsInlineLimit: () => true,
    reportCompressedSize: false,
    copyPublicDir: false,
    lib: {
      entry: path.resolve(import.meta.dirname, 'src', 'app', 'main.tsx'),
      formats: ['iife'],
      name: 'storydiff',
      fileName: () => 'viewer.js',
      cssFileName: 'viewer',
    },
  },
}));
