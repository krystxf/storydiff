// Screenshot every Storybook story (per theme) from a built `storybook-static` dir.
//
//   node capture.ts --static <storybook-static> --out <dir> [--themes light,dark] [--concurrency 4] [--no-a11y]
//                   [--story-errors]
//
// Writes <out>/<storyId>__<theme>.png and <out>/manifest.json.
// A story that throws shows Storybook's error screen. With --story-errors (the CLI) it is recorded as
// not captured, with its message; without it (the action, where one story that is not captured fails
// the whole job) the error screen is screenshotted like any other story.
import fs from 'node:fs';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { chromium, errors, type Page } from 'playwright';
import { AxeBuilder } from '@axe-core/playwright';
import {
  listStories,
  ensureDir,
  serveStatic,
  safeId,
  parseArgs,
  themesProblem,
  type ManifestEntry,
  type Snapshot,
  type A11yRule,
  type A11yResults,
} from './lib.ts';

// A snapshot above this size is skipped: the report embeds every snapshot.
const MAX_SNAPSHOT_BYTES = 3 * 1024 * 1024;

/** A rectangle in CSS pixels, from the top left of the page. */
type Area = { x: number; y: number; width: number; height: number };
/** What a screenshot covers: the indexes (in document.body.children) of what the story rendered outside its root, and the area. */
type StoryArea = { portals: number[]; area: Area | null };

/**
 * Runs inside the story page. Dialogs, popovers and toasts are often portalled to the body, outside
 * #storybook-root: the visible children of the body that are not Storybook's own, and the area that
 * holds them and the root (null when there are none: the root alone is captured, as it always was).
 */
function storyArea(): StoryArea {
  const own = (el: Element): boolean =>
    ['SCRIPT', 'STYLE', 'LINK', 'META', 'NOSCRIPT', 'TEMPLATE'].includes(el.tagName) ||
    el.id.startsWith('storybook-') || // the root, docs, highlights
    el.classList.contains('sb-wrapper'); // the loading, no-preview and error screens
  let box: { left: number; top: number; right: number; bottom: number } | null = null;
  const add = (r: DOMRect): void => {
    if (r.width < 1 || r.height < 1) return;
    box = box
      ? {
          left: Math.min(box.left, r.left),
          top: Math.min(box.top, r.top),
          right: Math.max(box.right, r.right),
          bottom: Math.max(box.bottom, r.bottom),
        }
      : { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
  };
  const portals: number[] = [];
  Array.from(document.body.children).forEach((el, n) => {
    if (own(el)) return;
    // The portal's container often has no size of its own (its content is fixed or absolute).
    const shown = [el, ...Array.from(el.querySelectorAll('*')).slice(0, 5000)].filter(
      (e) =>
        e.checkVisibility({ visibilityProperty: true }) && e.getBoundingClientRect().width >= 1 && e.getBoundingClientRect().height >= 1,
    );
    if (!shown.length) return;
    portals.push(n);
    for (const e of shown) add(e.getBoundingClientRect());
  });
  if (!portals.length) return { portals, area: null };
  const root = document.getElementById('storybook-root');
  if (root) add(root.getBoundingClientRect());
  const b = box!;
  const x = Math.max(0, Math.floor(b.left + scrollX));
  const y = Math.max(0, Math.floor(b.top + scrollY));
  return { portals, area: { x, y, width: Math.ceil(b.right + scrollX) - x, height: Math.ceil(b.bottom + scrollY) - y } };
}

/** Runs inside the story page: whether Storybook says the story finished rendering (its play function included). */
function storyRendered(): boolean {
  const preview = (window as { __STORYBOOK_PREVIEW__?: { currentRender?: { phase?: string } } }).__STORYBOOK_PREVIEW__;
  if (!preview) return document.readyState === 'complete'; // not a Storybook build that has it: the other waits are all there is
  const phase = preview.currentRender?.phase;
  return !!phase && ['completed', 'afterEach', 'finished', 'errored', 'aborted'].includes(phase);
}

/**
 * Runs inside the story page: why Storybook shows one of its own screens instead of the story, or
 * null. The error screen prints a stack trace with the URL of this run, so its screenshot is never
 * the same twice.
 */
function storyFailure(): string | null {
  const shows = (screen: string): boolean => document.body.classList.contains(`sb-show-${screen}`);
  if (shows('nopreview')) return 'Storybook has no preview for the story';
  if (!shows('errordisplay')) return null;
  const message = document.getElementById('error-message')?.textContent?.trim().replaceAll(location.origin, '');
  return `The story threw an error: ${message || '(no message)'}`;
}

/**
 * Runs inside the story page (Playwright serializes it, so it must not use anything from this
 * file). Returns the rendered story as static HTML plus the CSS that applies to it, with
 * fonts and images inlined as data URIs and no script anywhere.
 */
async function snapshotStory({ portals, area }: StoryArea): Promise<Snapshot> {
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
  // What the story portalled to the body is in the screenshot, so it is in the snapshot too.
  const extras = portals.map((n) => document.body.children[n]).filter((el) => el && el !== storyRoot);
  const familyName = (f: string): string =>
    f
      .trim()
      .replace(/^["']|["']$/g, '')
      .toLowerCase();
  const usedFamilies = new Set<string>();
  for (const el of [storyRoot, ...extras].flatMap((top) => [top, ...Array.from(top.querySelectorAll('*'))])) {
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
  const sources = root ? [source, ...extras] : [source];
  const clones = sources.map((el) => el.cloneNode(true) as Element);
  const clone = clones[0];
  const live = sources.flatMap((el) => [el, ...Array.from(el.querySelectorAll('*'))]);
  const copy = clones.flatMap((el) => [el, ...Array.from(el.querySelectorAll('*'))]);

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
      jobs.push(inlineUrls(style, document.baseURI).then((s) => to.setAttribute('style', s)));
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
  const size = root && extras.length && area ? { w: area.width, h: area.height } : null;
  return {
    html: root ? clones.map((el) => el.outerHTML).join('') : clone.innerHTML,
    css,
    htmlAttrs: attrs(document.documentElement),
    bodyAttrs: attrs(document.body),
    w: size ? size.w : Math.ceil(fallback ? document.documentElement.scrollWidth : rect.width),
    h: size ? size.h : Math.ceil(fallback ? document.documentElement.scrollHeight : rect.height),
  };
}

// How long a story may take, in ms.
const PAGE_TIMEOUT = 30_000; // its HTML and scripts
const RENDER_TIMEOUT = 15_000; // Storybook's root, and then its word that the story rendered
const NETWORK_TIMEOUT = 5_000; // after that, until nothing was loading for half a second
const IMAGES_TIMEOUT = 25_000; // the images of a story whose network is never quiet

/** What the page still loads, once its images and its own files are what counts; null when that is nothing. */
function stillLoading(): string | null {
  const image = Array.from(document.images).find((img) => !img.complete && img.loading !== 'lazy');
  if (image) return `the image ${image.currentSrc || image.src}`;
  return document.readyState === 'complete' ? null : 'the page';
}

const isInTime = (ready: Promise<unknown>): Promise<boolean> =>
  ready.then(
    () => true,
    () => false,
  );

/** Wait until the story's images are there. */
async function imagesLoaded(page: Page): Promise<void> {
  const deadline = Date.now() + IMAGES_TIMEOUT;
  for (;;) {
    const what = await page.evaluate(stillLoading);
    if (!what) return;
    if (Date.now() > deadline) throw new Error(`Waited ${(NETWORK_TIMEOUT + IMAGES_TIMEOUT) / 1000} seconds for ${what} to load`);
    await page.waitForTimeout(100);
  }
}

/** Wait for `ready`, and name what was waited for when it takes too long (Playwright's own message is about its call). */
async function waitFor(what: string, ms: number, ready: Promise<unknown>): Promise<void> {
  try {
    await ready;
  } catch (e) {
    throw e instanceof errors.TimeoutError ? new Error(`Waited ${ms / 1000} seconds for ${what}`, { cause: e }) : e;
  }
}

/**
 * Open a story and wait until it stands still. A quiet network is the best sign of that, but one
 * that polls or keeps a connection open never has it: after a while its images decide.
 */
async function settle(page: Page, url: string): Promise<void> {
  await waitFor("the story's page", PAGE_TIMEOUT, page.goto(url, { waitUntil: 'domcontentloaded', timeout: PAGE_TIMEOUT }));
  await waitFor(
    "Storybook's root element (#storybook-root)",
    RENDER_TIMEOUT,
    page.waitForSelector('#storybook-root', { state: 'attached', timeout: RENDER_TIMEOUT }),
  );
  // Storybook's own signal, where the build has it; a story that never gives it is captured as it is.
  const isRendered = await isInTime(page.waitForFunction(storyRendered, undefined, { timeout: RENDER_TIMEOUT }));
  const isQuiet = await isInTime(page.waitForLoadState('networkidle', { timeout: NETWORK_TIMEOUT }));
  // Kill animations/transitions and the blinking caret for stable pixels.
  await page.addStyleTag({
    content:
      '*,*::before,*::after{animation:none!important;transition:none!important;animation-duration:0s!important;caret-color:transparent!important}',
  });
  // Again: what loaded in between can have rendered the story anew.
  if (isRendered) await isInTime(page.waitForFunction(storyRendered, undefined, { timeout: RENDER_TIMEOUT }));
  if (!isQuiet) await imagesLoaded(page);
  await page.evaluate(() => document.fonts && document.fonts.ready).catch(() => {});
  await page.waitForTimeout(150);
}

// The same setup as Storybook's a11y addon: the story's body without Storybook's own chrome,
// the `region` rule off (a component rarely has landmarks), violations plus "needs review".
const AXE_EXCLUDE = ['.sb-wrapper', '#storybook-docs', '#storybook-highlights-root'];
const MAX_NODES_PER_RULE = 20;

/** axe's results cut down to what the report shows. */
async function checkA11y(page: Page): Promise<A11yResults> {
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
const isErrorScreenFailure = Boolean(args['story-errors']);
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
const server = await serveStatic(staticDir);
const { port } = server.address() as AddressInfo;
const browser = await chromium.launch();

const tasks: { story: (typeof stories)[number]; theme: string }[] = [];
for (const story of stories) for (const theme of themes) tasks.push({ story, theme });

const manifest: ManifestEntry[] = [];
let cursor = 0;

const VIEWPORT = { width: 1280, height: 900 };
/** Whether a screenshot of `area` (null: the whole page) reaches beyond the window. */
const isBeyondWindow = (area: Area | null): boolean =>
  !area || area.x + area.width > VIEWPORT.width || area.y + area.height > VIEWPORT.height;

async function worker(): Promise<void> {
  const ctx = await browser.newContext({
    viewport: VIEWPORT,
    deviceScaleFactor: 2,
    reducedMotion: 'reduce',
  });
  let page = await ctx.newPage();
  let isPageUsed = false;
  for (;;) {
    const t = tasks[cursor++];
    if (!t) break;
    const { story, theme } = t;
    const url = `http://127.0.0.1:${port}/iframe.html?id=${encodeURIComponent(story.id)}&viewMode=story&globals=theme:${theme}`;
    const file = `${safeId(story.id)}__${theme}.png`;
    try {
      if (isPageUsed) {
        await page.close();
        page = await ctx.newPage();
        isPageUsed = false;
      }
      await settle(page, url);
      const failure = isErrorScreenFailure && (await page.evaluate(storyFailure));
      if (failure) throw new Error(failure);

      const root = await page.$('#storybook-root');
      const box = root && (await root.boundingBox());
      const outside = await page.evaluate(storyArea);
      // Chromium lays text out a little differently in a page that had such a screenshot: the story that
      // comes next, which is another one on each run, would differ by a few pixels. It gets a new page.
      isPageUsed = isBeyondWindow(outside.area ?? box);
      let buf: Buffer;
      if (outside.area && outside.area.width >= 1 && outside.area.height >= 1) {
        // The root and what the story portalled to the body (a dialog, a popover, a toast).
        buf = await page.screenshot({ animations: 'disabled', fullPage: true, clip: outside.area });
      } else if (root && box && box.width > 1 && box.height > 1) {
        buf = await root.screenshot({ animations: 'disabled' });
      } else {
        buf = await page.screenshot({ animations: 'disabled', fullPage: true });
      }
      fs.writeFileSync(path.join(outDir!, file), buf);
      const entry: ManifestEntry = { id: story.id, title: story.title, name: story.name, theme, file };
      // The screenshot is what is checked; a snapshot that fails is only a missing extra.
      try {
        const json = JSON.stringify(await page.evaluate(snapshotStory, outside));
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
