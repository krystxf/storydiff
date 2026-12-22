// Screenshot every Storybook story (per theme) from a built `storybook-static` dir.
//
//   node capture.ts --static <storybook-static> --out <dir> [--themes light,dark] [--concurrency 4] [--no-a11y]
//
// Writes <out>/<storyId>__<theme>.png and <out>/manifest.json.
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { chromium } from 'playwright';
import { AxeBuilder } from '@axe-core/playwright';
import {
  listStories,
  ensureDir,
  safe,
  parseArgs,
  themesProblem,
  type ManifestEntry,
  type Snapshot,
  type A11yRule,
  type A11yResults,
} from './lib.ts';

const MIME: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.map': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.txt': 'text/plain',
};

function serve(root: string): Promise<http.Server> {
  const resolvedRoot = path.resolve(root);
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      try {
        let p = decodeURIComponent((req.url ?? '/').split('?')[0]);
        if (p === '/' || p === '') p = '/index.html';
        const file = path.join(resolvedRoot, p);
        if (!file.startsWith(resolvedRoot)) {
          res.writeHead(403);
          res.end();
          return;
        }
        if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) {
          res.writeHead(404);
          res.end('not found');
          return;
        }
        res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
        fs.createReadStream(file).pipe(res);
      } catch (e) {
        res.writeHead(500);
        res.end(String(e));
      }
    });
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

// A snapshot above this size is skipped: the report embeds every snapshot.
const MAX_SNAPSHOT_BYTES = 3 * 1024 * 1024;

/**
 * Runs inside the story page (Playwright serializes it, so it must not use anything from this
 * file). Returns the rendered story as static HTML plus the CSS that applies to it, with
 * fonts and images inlined as data URIs and no script anywhere.
 */
async function snapshotStory(): Promise<Snapshot> {
  const dataUrls = new Map<string, Promise<string | null>>();
  const toDataUrl = (url: string): Promise<string | null> => {
    let found = dataUrls.get(url);
    if (!found) {
      found = fetch(url)
        .then((r) => (r.ok ? r.blob() : Promise.reject(new Error(String(r.status)))))
        .then(
          (blob) =>
            new Promise<string>((resolve, reject) => {
              const reader = new FileReader();
              // readAsDataURL: the result is a string.
              reader.onload = () => resolve(reader.result as string);
              reader.onerror = () => reject(reader.error ?? new Error(`could not read ${url}`));
              reader.readAsDataURL(blob);
            }),
        )
        .catch(() => null);
      dataUrls.set(url, found);
    }
    return found;
  };
  const skippable = (u: string): boolean => !u || /^(data:|blob:|about:|#)/i.test(u);

  /** Replace every url(...) in CSS text with a data URI, resolving against `base`. */
  const inlineUrls = async (css: string, base: string): Promise<string> => {
    const re = /url\(\s*(["']?)(.*?)\1\s*\)/g;
    const found = new Set<string>();
    for (const m of css.matchAll(re)) if (!skippable(m[2])) found.add(m[2]);
    const resolved = new Map<string, string>();
    await Promise.all(
      [...found].map(async (raw) => {
        try {
          const data = await toDataUrl(new URL(raw.replace(/\\(.)/g, '$1'), base).href);
          if (data) resolved.set(raw, data);
        } catch {
          // leave the url as it is
        }
      }),
    );
    return css.replace(re, (all, _quote, raw) => (resolved.has(raw) ? `url("${resolved.get(raw)}")` : all));
  };

  // Font files are most of a snapshot's weight, and Storybook ships its own for its interface.
  // Keep only the @font-face rules for families the story's elements actually ask for.
  const storyRoot = document.getElementById('storybook-root') ?? document.body;
  const familyName = (f: string): string =>
    f
      .trim()
      .replace(/^["']|["']$/g, '')
      .toLowerCase();
  const usedFamilies = new Set<string>();
  for (const el of [storyRoot, ...Array.from(storyRoot.querySelectorAll('*'))]) {
    for (const pseudo of [null, '::before', '::after']) {
      for (const f of getComputedStyle(el, pseudo).fontFamily.split(',')) usedFamilies.add(familyName(f));
    }
  }

  const sheetCss = async (sheet: CSSStyleSheet): Promise<string | null> => {
    let rules: CSSRuleList;
    try {
      rules = sheet.cssRules;
    } catch {
      return null; // cross-origin sheet: its rules cannot be read
    }
    const base = sheet.href || document.baseURI;
    const parts: string[] = [];
    for (const rule of Array.from(rules)) {
      if (rule instanceof CSSImportRule && rule.styleSheet) {
        const imported = await sheetCss(rule.styleSheet);
        if (imported) parts.push(imported);
      } else if (rule instanceof CSSFontFaceRule && !usedFamilies.has(familyName(rule.style.getPropertyValue('font-family')))) {
        continue; // a font the story does not use
      } else {
        parts.push(await inlineUrls(rule.cssText, base));
      }
    }
    return parts.join('\n');
  };

  const css: string[] = [];
  for (const sheet of [...Array.from(document.styleSheets), ...document.adoptedStyleSheets]) {
    const text = await sheetCss(sheet);
    if (text && text.trim()) css.push(text);
  }

  const root = document.getElementById('storybook-root');
  const source: Element = root ?? document.body;
  const clone = source.cloneNode(true) as Element;
  const live = [source, ...Array.from(source.querySelectorAll('*'))];
  const copy = [clone, ...Array.from(clone.querySelectorAll('*'))];

  const jobs: Promise<void>[] = [];
  const inlineAttr = (el: Element, name: string, url: string): void => {
    if (skippable(url)) return;
    jobs.push(
      toDataUrl(new URL(url, document.baseURI).href).then((data) => {
        if (data) el.setAttribute(name, data);
      }),
    );
  };
  const drop: Element[] = [];
  live.forEach((from, n) => {
    const to = copy[n];
    const tag = from.tagName.toLowerCase();
    if (['script', 'noscript', 'style', 'link', 'iframe', 'object', 'embed'].includes(tag)) return void drop.push(to);
    for (const attr of Array.from(to.attributes)) if (/^on/i.test(attr.name)) to.removeAttribute(attr.name);
    if (tag === 'canvas') {
      try {
        const c = from as HTMLCanvasElement;
        const img = document.createElement('img');
        img.src = c.toDataURL();
        for (const attr of Array.from(to.attributes)) img.setAttribute(attr.name, attr.value);
        img.style.width ||= `${c.clientWidth}px`;
        img.style.height ||= `${c.clientHeight}px`;
        to.replaceWith(img);
      } catch {
        // a tainted canvas stays an empty canvas
      }
    } else if (tag === 'img') {
      const src = (from as HTMLImageElement).currentSrc || from.getAttribute('src') || '';
      to.removeAttribute('srcset');
      to.removeAttribute('sizes');
      to.removeAttribute('loading');
      if (src) inlineAttr(to, 'src', src);
    } else if (tag === 'source') {
      // The <img> next to it already shows the source that applied.
      if (to.parentElement?.tagName.toLowerCase() === 'picture') drop.push(to);
      else if (from.getAttribute('src')) inlineAttr(to, 'src', from.getAttribute('src')!);
    } else if (tag === 'video') {
      const poster = from.getAttribute('poster');
      if (poster) inlineAttr(to, 'poster', poster);
    } else if (tag === 'input') {
      const input = from as HTMLInputElement;
      if (input.type === 'checkbox' || input.type === 'radio') to.toggleAttribute('checked', input.checked);
      else if (input.type !== 'file') to.setAttribute('value', input.value);
    } else if (tag === 'textarea') {
      to.textContent = (from as HTMLTextAreaElement).value;
    } else if (tag === 'option') {
      to.toggleAttribute('selected', (from as HTMLOptionElement).selected);
    }
    const style = to.getAttribute('style');
    if (style && /url\(/i.test(style)) {
      jobs.push(inlineUrls(style, document.baseURI).then((s) => void to.setAttribute('style', s)));
    }
  });
  for (const el of drop) el.remove();
  await Promise.all(jobs);

  const attrs = (el: Element): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const a of Array.from(el.attributes)) if (!/^on/i.test(a.name)) out[a.name] = a.value;
    return out;
  };
  const rect = source.getBoundingClientRect();
  const fallback = !root;
  return {
    html: root ? clone.outerHTML : clone.innerHTML,
    css,
    htmlAttrs: attrs(document.documentElement),
    bodyAttrs: attrs(document.body),
    w: Math.ceil(fallback ? document.documentElement.scrollWidth : rect.width),
    h: Math.ceil(fallback ? document.documentElement.scrollHeight : rect.height),
  };
}

// The same setup as Storybook's a11y addon: the story's body without Storybook's own chrome,
// the `region` rule off (a component rarely has landmarks), violations plus "needs review".
const AXE_EXCLUDE = ['.sb-wrapper', '#storybook-docs', '#storybook-highlights-root'];
const MAX_NODES_PER_RULE = 20;

/** axe's results cut down to what the report shows. */
async function checkA11y(page: import('playwright').Page): Promise<A11yResults> {
  const results = await new AxeBuilder({ page })
    .include('body')
    .exclude(AXE_EXCLUDE)
    .options({ resultTypes: ['violations', 'incomplete'] }) // before disableRules: options() replaces the rules
    .disableRules(['region'])
    .analyze();
  const slim = (rules: typeof results.violations): A11yRule[] =>
    rules.map((r) => ({
      id: r.id,
      impact: r.impact ?? null,
      help: r.help,
      helpUrl: r.helpUrl,
      nodes: r.nodes.slice(0, MAX_NODES_PER_RULE).map((n) => ({
        target: n.target,
        html: n.html.slice(0, 300),
        failureSummary: (n.failureSummary ?? '').slice(0, 600),
      })),
    }));
  return { violations: slim(results.violations), incomplete: slim(results.incomplete) };
}

const args = parseArgs(process.argv.slice(2));
const staticDir = args.static as string | undefined;
const outDir = args.out as string | undefined;
const themes = String(args.themes ?? 'light')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
const a11yOn = !args['no-a11y'] && String(process.env.STORYDIFF_A11Y ?? 'true').toLowerCase() !== 'false';
const concurrency = parseInt(String(args.concurrency ?? '4'), 10);

if (!staticDir || !outDir) {
  console.error('Usage: capture.ts --static <dir> --out <dir> [--themes light,dark]');
  process.exit(1);
}
const themeProblem = themesProblem(String(args.themes ?? 'light'));
if (themeProblem) {
  console.error(`capture.ts: ${themeProblem}`);
  process.exit(1);
}

ensureDir(outDir);
const stories = listStories(staticDir);
const server = await serve(staticDir);
const { port } = server.address() as AddressInfo;
const browser = await chromium.launch();

const tasks: { story: (typeof stories)[number]; theme: string }[] = [];
for (const story of stories) for (const theme of themes) tasks.push({ story, theme });

const manifest: ManifestEntry[] = [];
let cursor = 0;

async function worker(): Promise<void> {
  const ctx = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    deviceScaleFactor: 2,
    reducedMotion: 'reduce',
  });
  const page = await ctx.newPage();
  for (;;) {
    const t = tasks[cursor++];
    if (!t) break;
    const { story, theme } = t;
    const url = `http://127.0.0.1:${port}/iframe.html?id=${encodeURIComponent(story.id)}&viewMode=story&globals=theme:${theme}`;
    const file = `${safe(story.id)}__${theme}.png`;
    try {
      await page.goto(url, { waitUntil: 'networkidle', timeout: 30000 });
      // Kill animations/transitions and the blinking caret for stable pixels.
      await page.addStyleTag({
        content:
          '*,*::before,*::after{animation:none!important;transition:none!important;animation-duration:0s!important;caret-color:transparent!important}',
      });
      await page.waitForSelector('#storybook-root', { state: 'attached', timeout: 15000 });
      await page.evaluate(() => document.fonts && document.fonts.ready).catch(() => {});
      await page.waitForTimeout(150);

      const root = await page.$('#storybook-root');
      const box = root && (await root.boundingBox());
      let buf: Buffer;
      if (root && box && box.width > 1 && box.height > 1) {
        buf = await root.screenshot({ animations: 'disabled' });
      } else {
        buf = await page.screenshot({ animations: 'disabled', fullPage: true });
      }
      fs.writeFileSync(path.join(outDir!, file), buf);
      const entry: ManifestEntry = { id: story.id, title: story.title, name: story.name, theme, file };
      // The screenshot is what is checked; a snapshot that fails is only a missing extra.
      try {
        const json = JSON.stringify(await page.evaluate(snapshotStory));
        if (Buffer.byteLength(json) > MAX_SNAPSHOT_BYTES) {
          console.warn(
            `  ! ${story.id} [${theme}]: snapshot is ${(Buffer.byteLength(json) / 1024 / 1024).toFixed(1)} MB (over 3 MB), skipped`,
          );
        } else {
          entry.snapshot = file.replace(/\.png$/, '.snapshot.json');
          fs.writeFileSync(path.join(outDir!, entry.snapshot), json);
        }
      } catch (e) {
        console.warn(`  ! ${story.id} [${theme}]: no snapshot: ${(e as Error).message}`);
      }
      if (a11yOn) {
        try {
          entry.a11y = await checkA11y(page);
        } catch (e) {
          console.warn(`  ! ${story.id} [${theme}]: accessibility not checked: ${(e as Error).message}`);
        }
      }
      manifest.push(entry);
    } catch (e) {
      console.error(`  ✗ ${story.id} [${theme}]: ${(e as Error).message}`);
      manifest.push({ id: story.id, title: story.title, name: story.name, theme, file: null, error: (e as Error).message });
    }
  }
  await ctx.close();
}

await Promise.all(Array.from({ length: Math.min(concurrency, tasks.length) || 1 }, worker));
fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
await browser.close();
server.close();

const ok = manifest.filter((m) => m.file).length;
console.log(`captured ${ok}/${tasks.length} screenshots (themes: ${themes.join(', ')}) -> ${outDir}`);
if (ok < tasks.length) process.exitCode = 1;
