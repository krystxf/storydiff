// Builds the viewer into what packages/cli inlines into every report: one script (viewer.js), one
// stylesheet (viewer.css) and the page around them (report.html, with __TITLE__, __CSS__, __JS__ and
// __DATA__ to fill). No chunks, no hashes, no assets of its own: the output is the same on every
// machine, so the copy committed in packages/cli/viewer can be checked against a fresh build.
import fs from 'node:fs';
import path from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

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

export default defineConfig(({ command }) => ({
  plugins: [react(), tailwindcss(), reportShell()],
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
