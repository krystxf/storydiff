/* oxlint-disable typescript/no-unsafe-argument, typescript/no-unsafe-type-assertion */
// Screenshot every Storybook story (per theme) from a built `storybook-static` dir.
//
//   node capture.ts --static <storybook-static> --out <dir> [--themes light,dark] [--concurrency 4] [--no-a11y]
//                   [--story-errors] [--checkout <dir>]
//
// Writes <out>/<storyId>__<theme>.png and <out>/manifest.json.
// --checkout is a folder of the commit that was built (default: this one), where storyFiles() looks for
// the file of each story.
// A story that throws shows Storybook's error screen. With --story-errors (the CLI) it is recorded as
// not captured, with its message; without it (the action, where one story that is not captured fails
// the whole job) the error screen is screenshotted like any other story.

import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';

import { AxeBuilder } from '@axe-core/playwright';
import * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';
import { FileSystem } from 'effect/FileSystem';
import * as Result from 'effect/Result';
import { chromium, errors, type Browser, type Page, type Request } from 'playwright';

import { messageOf } from './errors.ts';
import {
  listStories,
  serveStatic,
  safeId,
  scriptArgs,
  themesProblem,
  type ManifestEntry,
  type Snapshot,
  type A11yRule,
  type A11yResults,
} from './lib.ts';
import { startProgress } from './progress.ts';
import { Failure, runMain, stopSignal, wordsOf } from './runtime.ts';
import { storyFiles } from './story-file.ts';

// A snapshot above this size is skipped: the report embeds every snapshot.
const MAX_SNAPSHOT_BYTES = 3 * 1024 * 1024;

/** A rectangle in CSS pixels, from the top left of the page. */
type Area = { x: number; y: number; width: number; height: number };
/** What a screenshot covers: the indexes (in document.body.children) of what the story rendered outside its root, and the area. */
type StoryArea = { portals: number[]; area: Area | null };

/**
 * Runs inside the story page. A story is captured as its root's box, unless it draws outside it:
 * dialogs, popovers and toasts are often portalled to the body, and a child can be positioned
 * outside the root, or wider than it. Finds the visible children of the body that are not
 * Storybook's own, and the area that holds them, the root and what sticks out of it (null when there
 * is none of that: the root alone is captured).
 */
function storyArea(): StoryArea {
  type Box = { left: number; top: number; right: number; bottom: number };
  const MAX_ELEMENTS = 5000;
  /** CSS pixels: a carousel that hides nothing must not make a picture of a hundred screens. */
  const MAX_WIDTH = 6400;
  const own = (el: Element): boolean =>
    ['SCRIPT', 'STYLE', 'LINK', 'META', 'NOSCRIPT', 'TEMPLATE'].includes(el.tagName) ||
    el.id.startsWith('storybook-') || // the root, docs, highlights
    el.classList.contains('sb-wrapper'); // the loading, no-preview and error screens
  let box: Box | null = null;
  const add = (r: Box): void => {
    if (r.right - r.left < 1 || r.bottom - r.top < 1) return;
    box = box
      ? {
          left: Math.min(box.left, r.left),
          top: Math.min(box.top, r.top),
          right: Math.max(box.right, r.right),
          bottom: Math.max(box.bottom, r.bottom),
        }
      : { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
  };
  const root = document.getElementById('storybook-root');
  const rootBox = (root ?? document.body).getBoundingClientRect();

  /** In a box of 1×1 px that cuts its content off, as live regions are hidden: nobody sees it. */
  const forScreenReaders = (e: Element, top: Element): boolean => {
    const { width, height } = e.getBoundingClientRect();
    if (width > 0 && height > 0 && width <= 1 && height <= 1 && getComputedStyle(e).overflow !== 'visible') return true;
    const { position } = getComputedStyle(e);
    if (position === 'fixed') return false; // no box around it cuts it off
    // Only a positioned box cuts off an absolute one: the boxes between the two do not.
    const around = position === 'absolute' && e instanceof HTMLElement ? e.offsetParent : e.parentElement;
    return e !== top && !!around && top.contains(around) && forScreenReaders(around, top);
  };
  const portals: number[] = [];
  Array.from(document.body.children).forEach((el, n) => {
    if (own(el)) return;
    // The portal's container often has no size of its own (its content is fixed or absolute).
    const shown = [el, ...Array.from(el.querySelectorAll('*')).slice(0, MAX_ELEMENTS)].filter((e) => {
      const { width, height } = e.getBoundingClientRect();
      return width >= 1 && height >= 1 && e.checkVisibility({ visibilityProperty: true }) && !forScreenReaders(e, el);
    });
    if (!shown.length) return;
    portals.push(n);
    for (const e of shown) add(e.getBoundingClientRect());
  });

  /** The elements below `top`, those of open shadow roots included. */
  const below = (top: Element | ShadowRoot, found: Element[] = []): Element[] => {
    for (const el of Array.from(top.children)) {
      if (found.length >= MAX_ELEMENTS) break;
      found.push(el);
      if (el.shadowRoot) below(el.shadowRoot, found);
      below(el, found);
    }
    return found;
  };
  const parentOf = (el: Element): Element | null => {
    const top = el.getRootNode();
    return el.assignedSlot ?? el.parentElement ?? (top instanceof ShadowRoot ? top.host : null);
  };
  /** Whether a box reaches out of the root's: a rounded pixel does not. */
  const sticksOut = (r: Box): boolean =>
    r.right - r.left >= 1 &&
    r.bottom - r.top >= 1 &&
    (r.left <= rootBox.left - 1 || r.top <= rootBox.top - 1 || r.right >= rootBox.right + 1 || r.bottom >= rootBox.bottom + 1);
  const isClear = (color: string): boolean => color === 'transparent' || /^rgba\(.*, 0\)$|\/ 0\)$/.test(color);
  /** Whether a style draws a box; that of an invisible layer over the page (where toasts go) does not. */
  const paints = (style: CSSStyleDeclaration): boolean =>
    !isClear(style.backgroundColor) ||
    style.backgroundImage !== 'none' ||
    ['Top', 'Right', 'Bottom', 'Left'].some((side) => {
      const border = (what: string): string => style.getPropertyValue(`border-${side.toLowerCase()}-${what}`);
      return parseFloat(border('width')) > 0 && !['none', 'hidden'].includes(border('style')) && !isClear(border('color'));
    });
  const draws = (el: Element, style: CSSStyleDeclaration): boolean =>
    ['IMG', 'svg', 'CANVAS', 'VIDEO', 'IFRAME', 'INPUT', 'TEXTAREA', 'SELECT', 'PROGRESS', 'METER', 'OBJECT', 'EMBED'].includes(
      el.tagName,
    ) || paints(style);
  /**
   * What `clip` and `clip-path` leave of an element's box: nothing for text that is for screen readers
   * only. Exact for the shapes with straight sides; the box for a circle, a path or an SVG.
   */
  const clippedBox = (style: CSSStyleDeclaration, r: Box): Box => {
    const [width, height] = [r.right - r.left, r.bottom - r.top];
    const px = (length: string, whole: number): number => (parseFloat(length) || 0) * (length.endsWith('%') ? whole / 100 : 1);
    const [, sides] = /^rect\((.*)\)$/.exec(style.clip) ?? [];
    if (sides) {
      const [top = 'auto', right = 'auto', bottom = 'auto', left = 'auto'] = sides.split(/[, ]+/);
      const at = (side: string, auto: number): number => (side === 'auto' ? auto : px(side, 0));
      return { left: r.left + at(left, 0), top: r.top + at(top, 0), right: r.left + at(right, width), bottom: r.top + at(bottom, height) };
    }
    const [, shape = '', inside = ''] = /^(\w+)\((.*)\)/.exec(style.clipPath) ?? [];
    if (shape === 'inset') {
      const [box = ''] = inside.split(' round ');
      const [top = '', right = top, bottom = top, left = right] = box.split(' ');
      return {
        left: r.left + px(left, width),
        top: r.top + px(top, height),
        right: r.right - px(right, width),
        bottom: r.bottom - px(bottom, height),
      };
    }
    if (shape === 'polygon') {
      const points = inside.replace(/^\w+, /, '').split(', ');
      const xs = points.map((point) => r.left + px(point.split(' ')[0] ?? '', width));
      const ys = points.map((point) => r.top + px(point.split(' ')[1] ?? '', height));
      return { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) };
    }
    return /^(circle|ellipse)$/.test(shape) && /^0(px|%)?( |$)/.test(inside) ? { ...r, right: r.left } : r;
  };
  const overlap = (a: Box, b: Box): Box => ({
    left: Math.max(a.left, b.left),
    top: Math.max(a.top, b.top),
    right: Math.min(a.right, b.right),
    bottom: Math.min(a.bottom, b.bottom),
  });
  const holdsFixed = (style: CSSStyleDeclaration): boolean =>
    style.transform !== 'none' || style.filter !== 'none' || /paint|layout|strict|content/.test(style.contain);
  /** Whether an element is what a child with that position is placed in, and so can hide it. */
  const isHolder = (style: CSSStyleDeclaration, position: string): boolean =>
    position === 'fixed' ? holdsFixed(style) : position !== 'absolute' || style.position !== 'static' || holdsFixed(style);
  /**
   * What is left of a box in `el` after the elements around it that hide what overflows them; null when
   * nothing is, or no more than the 1×1 px that hide a live region. `pseudo` is the style of the ::before or ::after of `el` whose box it is.
   */
  const visiblePart = (el: Element, r: Box, pseudo?: CSSStyleDeclaration): Box | null => {
    if (!el.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return null;
    let left: Box = { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
    if (pseudo) left = overlap(left, clippedBox(pseudo, r));
    let { position } = pseudo ?? getComputedStyle(el);
    for (let at: Element | null = el; at && at !== root; at = parentOf(at)) {
      const style = getComputedStyle(at);
      const outer = at.getBoundingClientRect();
      if (style.clip !== 'auto' || style.clipPath !== 'none') left = overlap(left, clippedBox(style, outer));
      if ((at === el && !pseudo) || !isHolder(style, position)) continue;
      position = style.position;
      if (style.overflowX !== 'visible') {
        left.left = Math.max(left.left, outer.left);
        left.right = Math.min(left.right, outer.right);
      }
      if (style.overflowY !== 'visible') {
        left.top = Math.max(left.top, outer.top);
        left.bottom = Math.min(left.bottom, outer.bottom);
      }
    }
    return left.right - left.left > 1 || left.bottom - left.top > 1 ? left : null;
  };
  /** The boxes of the text right in `el`, a line each, no higher than the line. */
  const lines = (el: Element, style: CSSStyleDeclaration): Box[] => {
    const text = Array.from(el.childNodes).filter((node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim());
    const height = parseFloat(style.lineHeight); // NaN for "normal", which is never less than the letters
    return text.flatMap((node) => {
      const range = document.createRange();
      range.selectNodeContents(node);
      return Array.from(range.getClientRects()).map((r) => {
        const spare = Math.max(0, (r.height - height) / 2 || 0);
        return { left: r.left, top: r.top + spare, right: r.right, bottom: r.bottom - spare };
      });
    });
  };
  /** The box of a ::before or ::after of `el`, from its style: the page has no other way to ask for it. Null when it draws nothing. */
  const pseudoBox = (el: Element, style: CSSStyleDeclaration): Box | null => {
    if (['none', 'normal'].includes(style.content) || style.display === 'none') return null;
    if (style.visibility !== 'visible' || style.opacity === '0') return null;
    if (style.content === '""' && !paints(style)) return null;
    // In the flow it is in the element's own box.
    if (!['absolute', 'fixed'].includes(style.position)) return el.getBoundingClientRect();
    let holder: Element | null = el;
    while (holder && !isHolder(getComputedStyle(holder), style.position)) holder = parentOf(holder);
    const outer = holder?.getBoundingClientRect();
    const isFixedToPage = !holder && style.position === 'fixed';
    const from = {
      x: outer ? outer.left + holder!.clientLeft - holder!.scrollLeft : isFixedToPage ? 0 : -scrollX,
      y: outer ? outer.top + holder!.clientTop - holder!.scrollTop : isFixedToPage ? 0 : -scrollY,
    };
    const sum = (...names: string[]): number => names.reduce((n, name) => n + (parseFloat(style.getPropertyValue(name)) || 0), 0);
    const isWhole = style.boxSizing === 'border-box';
    const width = sum('width') + (isWhole ? 0 : sum('padding-left', 'padding-right', 'border-left-width', 'border-right-width'));
    const height = sum('height') + (isWhole ? 0 : sum('padding-top', 'padding-bottom', 'border-top-width', 'border-bottom-width'));
    const [x, y] = [from.x + sum('left', 'margin-left'), from.y + sum('top', 'margin-top')];
    if (style.transform === 'none') return { left: x, top: y, right: x + width, bottom: y + height };
    const [originX = 0, originY = 0] = style.transformOrigin.split(' ').map(parseFloat);
    const matrix = new DOMMatrix(style.transform);
    const corners = (
      [
        [0, 0],
        [width, 0],
        [0, height],
        [width, height],
      ] as const
    ).map(([left, top]) => matrix.transformPoint(new DOMPoint(left - originX, top - originY)));
    const xs = corners.map((corner) => x + originX + corner.x);
    const ys = corners.map((corner) => y + originY + corner.y);
    return { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) };
  };
  /** What is visible of the ::before and ::after of `el`. */
  const pseudoParts = (el: Element): Box[] =>
    ['::before', '::after'].flatMap((name) => {
      const style = getComputedStyle(el, name);
      const drawn = pseudoBox(el, style);
      return (drawn && visiblePart(el, drawn, style)) ?? [];
    });

  let isOutside = false;
  // The boxes above are those of the elements alone.
  for (const top of portals.flatMap((n) => document.body.children[n] ?? []))
    for (const el of [top, ...below(top)]) pseudoParts(el).forEach(add);
  // Without a size of its own the root is not what is captured: the whole page is, as it always was.
  if (root && ((rootBox.width > 1 && rootBox.height > 1) || portals.length)) {
    for (const el of below(root)) {
      const style = getComputedStyle(el);
      const boxes = lines(el, style);
      if (sticksOut(el.getBoundingClientRect()) && draws(el, style)) boxes.push(el.getBoundingClientRect());
      const parts = boxes.filter(sticksOut).flatMap((r) => visiblePart(el, r) ?? []);
      for (const part of [...parts, ...pseudoParts(el)].filter(sticksOut)) {
        isOutside = true;
        add(part);
      }
    }
  }
  if (!portals.length && !isOutside) return { portals, area: null };
  if (root) add(rootBox);
  const page = document.documentElement;
  const b = box!;
  const x = Math.max(0, Math.floor(b.left + scrollX));
  const y = Math.max(0, Math.floor(b.top + scrollY));
  const right = Math.min(Math.ceil(b.right + scrollX), Math.max(page.scrollWidth, page.clientWidth), x + MAX_WIDTH);
  const bottom = Math.min(Math.ceil(b.bottom + scrollY), Math.max(page.scrollHeight, page.clientHeight));
  return { portals, area: { x, y, width: right - x, height: bottom - y } };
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
 * fonts and images inlined as data URIs and no script anywhere, and the addresses of those that did
 * not load in `timeout` ms (for all of them together).
 */
async function snapshotStory({ portals, area, timeout }: StoryArea & { timeout: number }): Promise<{ snapshot: Snapshot; late: string[] }> {
  const signal = AbortSignal.timeout(timeout);
  const late: string[] = [];
  const dataUrls = new Map<string, Promise<string | null>>();
  const toDataUrl = (url: string): Promise<string | null> => {
    let found = dataUrls.get(url);
    if (!found) {
      found = fetch(url, { signal })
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
        .catch(() => {
          if (signal.aborted) late.push(url);
          return null;
        });
      dataUrls.set(url, found);
    }
    return found;
  };
  const skippable = (u: string): boolean => !u || /^(data:|blob:|about:|#)/i.test(u);

  /** Replace every url(...) in CSS text with a data URI, resolving against `base`. */
  const inlineUrls = async (css: string, base: string): Promise<string> => {
    const re = /url\(\s*(["']?)(.*?)\1\s*\)/g;
    const found = new Set<string>();
    for (const [, , url = ''] of css.matchAll(re)) if (!skippable(url)) found.add(url);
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
  const extras = portals.flatMap((n) => document.body.children[n] ?? []).filter((el) => el !== storyRoot);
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
    const parts = await Promise.all(
      Array.from(rules).map(async (rule) => {
        if (rule instanceof CSSImportRule && rule.styleSheet) return sheetCss(rule.styleSheet);
        if (rule instanceof CSSFontFaceRule && !usedFamilies.has(familyName(rule.style.getPropertyValue('font-family')))) return null; // a font the story does not use
        return inlineUrls(rule.cssText, base);
      }),
    );
    return parts.filter(Boolean).join('\n');
  };

  // Not awaited yet: all files share one time limit, so one that never comes must not hold up the others.
  const sheets = Promise.all([...Array.from(document.styleSheets), ...document.adoptedStyleSheets].map(sheetCss));

  const root = document.getElementById('storybook-root');
  const source: Element = root ?? document.body;
  const sources = root ? [source, ...extras] : [source];
  const clones = sources.map((el) => el.cloneNode(true) as Element);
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
    if (!to) throw new Error('its copy lacks some of its elements'); // a custom element is made anew in it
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
  const css = (await sheets).flatMap((text) => (text?.trim() ? text : []));

  const attrs = (el: Element): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const a of Array.from(el.attributes)) if (!/^on/i.test(a.name)) out[a.name] = a.value;
    return out;
  };
  const rect = source.getBoundingClientRect();
  const isFallback = !root;
  const size = root && area ? { w: area.width, h: area.height } : null;
  const snapshot = {
    html: clones.map((el) => (root ? el.outerHTML : el.innerHTML)).join(''),
    css,
    htmlAttrs: attrs(document.documentElement),
    bodyAttrs: attrs(document.body),
    w: size ? size.w : Math.ceil(isFallback ? document.documentElement.scrollWidth : rect.width),
    h: size ? size.h : Math.ceil(isFallback ? document.documentElement.scrollHeight : rect.height),
  };
  return { snapshot, late };
}

// How long a story may take, in ms.
const PAGE_TIMEOUT = 30_000; // its HTML and scripts
const RENDER_TIMEOUT = 15_000; // Storybook's root, and then its word that the story rendered
const NETWORK_TIMEOUT = 30_000; // after that, until nothing was loading for half a second
const LATE_TIMEOUT = 10_000; // after that, for the fonts, and for the files of the snapshot: most are there by now
const POLLING_AFTER = 5_000; // into that wait: from when on requests that only repeat do not count
const POLLS = 3; // a request that was answered this often is a poll
const EXTRA_TIMEOUT = 60_000; // the snapshot, and the accessibility check: a page that hangs there keeps its screenshot
const STORY_TIMEOUT = 360_000; // all of it: more than its parts can take together, for a page that stops answering in between

/** Fails, as `what` it waited for, when the effect takes longer. */
const within = (duration: number, what: string) =>
  Effect.timeoutOrElse({ duration, orElse: () => Effect.fail(new Failure({ message: `Waited ${duration / 1000} seconds for ${what}` })) });

/** One of Playwright's calls. Its messages have colors for a terminal. */
const browserCall = <A>(call: () => Promise<A>) =>
  Effect.tryPromise({ try: call, catch: (cause) => new Failure({ message: stripVTControlCharacters(messageOf(cause)), cause }) });

/** Follows what a page loads from now on. */
function followRequests(page: Page) {
  const open = new Set<Request>();
  const answered = new Map<string, number>();
  let last = Date.now();
  const idOf = (request: Request): string => `${request.method()} ${request.url()} ${request.postData() ?? ''}`;
  /** Whether a request says nothing about the story being ready: one more poll, or a stream of events, which never ends. */
  const isRepeated = (request: Request): boolean => request.resourceType() === 'eventsource' || (answered.get(idOf(request)) ?? 0) >= POLLS;
  const onRequest = (request: Request): void => {
    open.add(request);
    if (!isRepeated(request)) last = Date.now();
  };
  const onEnd = (request: Request): void => {
    if (!open.delete(request)) return; // of the story before
    if (!isRepeated(request)) last = Date.now();
    answered.set(idOf(request), (answered.get(idOf(request)) ?? 0) + 1);
  };
  page.on('request', onRequest).on('requestfinished', onEnd).on('requestfailed', onEnd);
  return {
    pending: () => [...open].find((request) => !isRepeated(request)),
    isQuiet: () => ![...open].some((request) => !isRepeated(request)) && Date.now() - last > 500,
    stop: () => void page.off('request', onRequest).off('requestfinished', onEnd).off('requestfailed', onEnd),
  };
}

/** Wait for `ready`, and name what was waited for when it takes too long (Playwright's own message is about its call). */
const waitFor = (what: string, ms: number, ready: () => Promise<unknown>) =>
  Effect.mapError(browserCall(ready), (e) =>
    e.cause instanceof errors.TimeoutError ? new Failure({ message: `Waited ${ms / 1000} seconds for ${what}`, cause: e.cause }) : e,
  );

/**
 * Wait until the story has loaded. A quiet network is the sign of that, but a story that polls never
 * has one: after a while requests that only repeat do not count. Gives what was still loading when
 * the time was over, or null.
 */
const loaded = (page: Page, requests: ReturnType<typeof followRequests>) => {
  const quiet = browserCall(() => page.waitForLoadState('networkidle', { timeout: NETWORK_TIMEOUT })).pipe(
    Effect.as(null),
    Effect.orElseSucceed(() => requests.pending()?.url() ?? 'one request after the other'),
  );
  const quietButForPolls = Effect.gen(function* () {
    yield* Effect.sleep(POLLING_AFTER);
    while (!requests.isQuiet()) yield* Effect.sleep(50);
    return null;
  });
  return Effect.raceFirst(quiet, quietButForPolls);
};

/** Open a story and wait until it stands still. Gives what it was still loading when that took too long, or null. */
const settle = Effect.fnUntraced(function* (page: Page, url: string) {
  const requests = yield* Effect.acquireRelease(
    Effect.sync(() => followRequests(page)),
    ({ stop }) => Effect.sync(stop),
  );
  yield* waitFor("the story's page", PAGE_TIMEOUT, () => page.goto(url, { waitUntil: 'domcontentloaded', timeout: PAGE_TIMEOUT }));
  yield* waitFor("Storybook's root element (#storybook-root)", RENDER_TIMEOUT, () =>
    page.waitForSelector('#storybook-root', { state: 'attached', timeout: RENDER_TIMEOUT }),
  );
  // Storybook's own signal, where the build has it; a story that never gives it is captured as it is.
  const rendered = Effect.isSuccess(browserCall(() => page.waitForFunction(storyRendered, undefined, { timeout: RENDER_TIMEOUT })));
  const isRendered = yield* rendered;
  let loading = yield* loaded(page, requests);
  // What comes next has no limit of its own, and a page in an endless loop never answers it.
  yield* waitFor("the story's page to answer", RENDER_TIMEOUT, () =>
    page.waitForSelector('html', { state: 'attached', timeout: RENDER_TIMEOUT }),
  );
  // Kill animations/transitions and the blinking caret for stable pixels.
  yield* browserCall(() =>
    page.addStyleTag({
      content:
        '*,*::before,*::after{animation:none!important;transition:none!important;animation-duration:0s!important;caret-color:transparent!important}',
    }),
  );
  // Again: what loaded in between can have rendered the story anew.
  if (isRendered) yield* rendered;
  // Never ready while an image is loading, and the screenshot waits for them too: give up on what does not come.
  const timeout = loading ? LATE_TIMEOUT : NETWORK_TIMEOUT;
  const fonts = browserCall(() => page.waitForFunction(() => document.fonts.ready.then(() => true), undefined, { timeout }));
  if (!(yield* Effect.isSuccess(fonts))) {
    loading ??= requests.pending()?.url() ?? 'its fonts'; // before the stop, which ends the request
    yield* Effect.ignore(browserCall(() => page.evaluate(() => window.stop())));
  }
  yield* Effect.sleep(150);
  return loading;
}, Effect.scoped);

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

/** The root of the story and what it draws outside it (a dialog, a popover, a toast, a child that sticks out). */
async function screenshot(page: Page, { area }: StoryArea): Promise<Buffer> {
  if (area && area.width >= 1 && area.height >= 1) return page.screenshot({ animations: 'disabled', fullPage: true, clip: area });
  const root = await page.$('#storybook-root');
  const box = root && (await root.boundingBox());
  if (root && box && box.width > 1 && box.height > 1) return root.screenshot({ animations: 'disabled' });
  return page.screenshot({ animations: 'disabled', fullPage: true });
}

/** Less than the CLI waits for this process before it kills it. */
const CLOSE_TIMEOUT = '4 seconds';

/** The browser, until the scope closes. */
const openBrowser = Effect.gen(function* () {
  // The scope has it before it runs: a browser that is only starting has a temporary profile already, which its
  // close() removes. Ctrl+C is ours: Playwright would close the browser, and each story that is left would fail.
  const launching = yield* Effect.acquireRelease(
    Effect.sync(() => ({ browser: chromium.launch({ handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false }) })),
    ({ browser }) => browserCall(async () => (await browser).close()).pipe(Effect.timeout(CLOSE_TIMEOUT), Effect.ignore),
  );
  return yield* browserCall(() => launching.browser);
});

const VIEWPORT = { width: 1280, height: 900 };

/**
 * A page in a browser profile of its own, until the scope closes: a story must not see what an earlier one saved
 * (localStorage, cookies, IndexedDB…), nor get a page that froze or crashed. Chromium also lays text out a little
 * differently in a page that had a screenshot beyond the window.
 */
const openPage = Effect.fnUntraced(function* (browser: Browser) {
  const context = yield* Effect.acquireRelease(
    browserCall(() => browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 2, reducedMotion: 'reduce' })),
    // Not when the run is stopped: the browser closes then, with all its pages.
    (opened) => (stopSignal() ? Effect.void : browserCall(() => opened.close()).pipe(Effect.timeout(CLOSE_TIMEOUT), Effect.ignore)),
    { interruptible: true }, // or the story's time limit could not end it
  );
  return yield* browserCall(() => context.newPage());
});

const USAGE = 'Usage: capture.ts --static <dir> --out <dir> [--themes light,dark]';

const captureStories = Effect.gen(function* () {
  const args = yield* scriptArgs(
    {
      static: { type: 'string' },
      out: { type: 'string' },
      themes: { type: 'string', default: 'light' },
      'no-a11y': { type: 'boolean' },
      'story-errors': { type: 'boolean' },
      concurrency: { type: 'string', default: '4' },
      checkout: { type: 'string', default: '.' },
    },
    USAGE,
  );
  const { static: staticDir, out: outDir } = args;
  const themes = args.themes
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const isA11yOn = !args['no-a11y'] && String(process.env.STORYDIFF_A11Y ?? 'true').toLowerCase() !== 'false';
  const isErrorScreenFailure = Boolean(args['story-errors']);
  if (!staticDir || !outDir) return yield* new Failure({ message: USAGE });
  const themeProblem = themesProblem(args.themes);
  if (themeProblem) return yield* new Failure({ message: `capture.ts: ${themeProblem}` });

  const fs = yield* FileSystem;
  yield* fs.makeDirectory(outDir, { recursive: true });
  const stories = yield* listStories(staticDir);
  const files = yield* storyFiles(yield* listStories(staticDir, ''), args.checkout);
  const origin = `http://127.0.0.1:${yield* serveStatic(staticDir)}`;
  const browser = yield* openBrowser;
  // Playwright leaves a page unanswered that was being opened when the browser went away.
  const gone = yield* Deferred.make<never, Failure>();
  browser.once('disconnected', () => Deferred.doneUnsafe(gone, Effect.fail(new Failure({ message: 'The browser was closed' }))));

  const tasks = stories.flatMap((story) => themes.map((theme) => ({ story, theme })));
  const progress = yield* startProgress(tasks.length);
  /** Print a line about one story, in place of the progress. */
  const say = (mark: string, { story, theme }: (typeof tasks)[number], line: string): void => {
    progress.clear();
    console.error(`  ${mark} ${story.id} [${theme}]: ${line}`);
  };

  const captureStory = Effect.fnUntraced(function* (task: (typeof tasks)[number]) {
    const { story, theme } = task;
    const page = yield* openPage(browser);
    const loading = yield* settle(page, `${origin}/iframe.html?id=${encodeURIComponent(story.id)}&viewMode=story&globals=theme:${theme}`);
    const failure = isErrorScreenFailure && (yield* browserCall(() => page.evaluate(storyFailure)));
    if (failure) return yield* new Failure({ message: failure });

    const outside = yield* browserCall(() => page.evaluate(storyArea));
    const file = `${safeId(story.id)}__${theme}.png`;
    yield* fs.writeFile(path.join(outDir, file), yield* browserCall(() => screenshot(page, outside)));
    const entry: ManifestEntry = { id: story.id, title: story.title, name: story.name, theme, file, storyFile: files.get(story.id) };
    if (loading) {
      entry.unsettled = `captured while it was still loading, after ${NETWORK_TIMEOUT / 1000} seconds: ${loading.replace(origin, '')}`;
      say('!', task, entry.unsettled);
    }
    // The screenshot is what is checked; a snapshot or an accessibility check that fails is only a missing extra.
    const saveSnapshot = Effect.gen(function* () {
      const { snapshot, late } = yield* browserCall(() => page.evaluate(snapshotStory, { ...outside, timeout: LATE_TIMEOUT }));
      if (late.length) say('!', task, `snapshot without what did not load in ${LATE_TIMEOUT / 1000} seconds: ${late.join(', ')}`);
      const json = JSON.stringify(snapshot);
      const size = Buffer.byteLength(json);
      if (size > MAX_SNAPSHOT_BYTES) return say('!', task, `snapshot is ${(size / 1024 / 1024).toFixed(1)} MB (over 3 MB), skipped`);
      const snapshotFile = file.replace(/\.png$/, '.snapshot.json');
      yield* fs.writeFileString(path.join(outDir, snapshotFile), json);
      entry.snapshot = snapshotFile;
    }).pipe(within(EXTRA_TIMEOUT, 'it'));
    yield* Effect.catch(saveSnapshot, (e) => Effect.sync(() => say('!', task, `no snapshot: ${wordsOf(e)}`)));
    if (isA11yOn) {
      const results = yield* Effect.result(browserCall(() => checkA11y(page)).pipe(within(EXTRA_TIMEOUT, 'it')));
      if (Result.isSuccess(results)) entry.a11y = results.success;
      else say('!', task, `accessibility not checked: ${results.failure.message}`);
    }
    return entry;
  }, Effect.scoped);

  const manifest = yield* Effect.forEach(
    tasks,
    (task) =>
      captureStory(task).pipe(
        Effect.raceFirst(Deferred.await(gone)),
        within(STORY_TIMEOUT, 'the story'),
        Effect.catch((e) => {
          const { id, title, name } = task.story;
          const error = wordsOf(e);
          say('✗', task, error);
          return Effect.succeed<ManifestEntry>({ id, title, name, theme: task.theme, file: null, storyFile: files.get(id), error });
        }),
        Effect.tap(() => Effect.sync(progress.step)),
      ),
    { concurrency: parseInt(args.concurrency, 10) || 1 },
  );
  progress.clear();
  yield* fs.writeFileString(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2));

  const ok = manifest.filter((m) => m.file).length;
  console.log(`captured ${ok}/${tasks.length} screenshots (themes: ${themes.join(', ')})`);
  if (ok < tasks.length) process.exitCode = 1;
});

runMain(captureStories);
