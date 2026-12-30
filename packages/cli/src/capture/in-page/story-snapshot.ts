// The story as static HTML and CSS, for the report's "Rendered" view.
//
// All of this runs inside the story's page. runInPage() sends everything that this file exports there, and nothing
// else: so nothing here is imported, and everything is exported (ESLint checks that).

import type { Snapshot } from '../../report.ts';
import type { StoryArea } from './story-area.ts';

type ToDataUrl = (url: string) => Promise<string | null>;

/** Loads files as data URIs, each once and all of them within `timeout` ms. `late` gets the addresses that did not load in it. */
export const fileLoader = (timeout: number): { toDataUrl: ToDataUrl; late: string[] } => {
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
              const fail = (): void => reject(reader.error ?? new Error(`could not read ${url}`));
              reader.onload = () => (typeof reader.result === 'string' ? resolve(reader.result) : fail());
              reader.onerror = fail;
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
  return { toDataUrl, late };
};

export const skippable = (u: string): boolean => !u || /^(data:|blob:|about:|#)/i.test(u);

/** Replace every url(...) in CSS text with a data URI, resolving against `base`. */
export const inlineUrls = async (css: string, base: string, toDataUrl: ToDataUrl): Promise<string> => {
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
  return css.replace(re, (all: string, _quote: string, raw: string) => (resolved.has(raw) ? `url("${resolved.get(raw)}")` : all));
};

export const familyName = (f: string): string =>
  f
    .trim()
    .replace(/^["']|["']$/g, '')
    .toLowerCase();

/** The font families that the elements in `tops`, and those below them, ask for. */
export const fontFamilies = (tops: Element[]): Set<string> => {
  const usedFamilies = new Set<string>();
  for (const el of tops.flatMap((top) => [top, ...Array.from(top.querySelectorAll('*'))])) {
    for (const pseudo of [null, '::before', '::after']) {
      for (const f of getComputedStyle(el, pseudo).fontFamily.split(',')) usedFamilies.add(familyName(f));
    }
  }
  return usedFamilies;
};

/** The rules of a stylesheet, its imports included, without the fonts that are not in `usedFamilies`. */
export const sheetCss = async (sheet: CSSStyleSheet, usedFamilies: Set<string>, toDataUrl: ToDataUrl): Promise<string | null> => {
  let rules: CSSRuleList;
  try {
    rules = sheet.cssRules;
  } catch {
    return null; // cross-origin sheet: its rules cannot be read
  }
  const base = sheet.href || document.baseURI;
  const parts = await Promise.all(
    Array.from(rules).map(async (rule) => {
      if (rule instanceof CSSImportRule && rule.styleSheet) return sheetCss(rule.styleSheet, usedFamilies, toDataUrl);
      if (rule instanceof CSSFontFaceRule && !usedFamilies.has(familyName(rule.style.getPropertyValue('font-family')))) return null; // a font the story does not use
      return inlineUrls(rule.cssText, base, toDataUrl);
    }),
  );
  return parts.filter(Boolean).join('\n');
};

/** Puts an image of what is drawn on a canvas in place of its copy, which is empty. */
export const showDrawing = (c: HTMLCanvasElement, to: Element): void => {
  try {
    const img = document.createElement('img');
    img.src = c.toDataURL();
    for (const attr of Array.from(to.attributes)) img.setAttribute(attr.name, attr.value);
    const { width, height } = getComputedStyle(c);
    img.style.width ||= width;
    img.style.height ||= height;
    to.replaceWith(img);
  } catch {
    // a tainted canvas stays an empty canvas
  }
};

/** Not `instanceof`: an element that the document of an iframe made has the classes of that iframe. */
export const isTag = <T extends keyof HTMLElementTagNameMap>(el: Element, tag: T): el is HTMLElementTagNameMap[T] =>
  el.localName === tag && el.namespaceURI === 'http://www.w3.org/1999/xhtml';

/** Writes what a form field holds into its copy: HTML only has what is an attribute, or text. */
export const keepValue = (from: Element, to: Element): void => {
  if (isTag(from, 'input')) {
    if (from.type === 'checkbox' || from.type === 'radio') to.toggleAttribute('checked', from.checked);
    else if (from.type !== 'file') to.setAttribute('value', from.value);
  } else if (isTag(from, 'textarea')) {
    to.textContent = from.value;
  } else if (isTag(from, 'option')) {
    to.toggleAttribute('selected', from.selected);
  }
};

export const hasStyle = (el: Element): el is Element & ElementCSSInlineStyle => 'style' in el;

/**
 * Fills in what is lost when the `style` attribute is read again: of `border: 1px solid var(--line)` with a
 * `borderTopColor` set after it, the other parts have no value there. Only that: `font: 16px/1.5 var(--f)` has to
 * stay as it is, because its children inherit the 1.5, not the pixels.
 */
export const keepStyle = (from: Element, to: Element): void => {
  if (!hasStyle(from) || !hasStyle(to)) return;
  const written = document.createElement('i').style;
  written.cssText = from.style.cssText;
  const kept = new Set(Array.from(written));
  for (const name of Array.from(from.style)) {
    if (kept.has(name)) continue;
    to.style.setProperty(name, getComputedStyle(from).getPropertyValue(name), from.style.getPropertyPriority(name));
  }
};

/** Makes the copies (`copy`, in the order of the elements in `live`) show what the elements show, without a script or a file of their own. */
export const makeStatic = async (live: Element[], copy: Element[], toDataUrl: ToDataUrl): Promise<void> => {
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
    // An SVG animation, which the screenshot does not have either: it would go on in the report.
    if (['animate', 'animatemotion', 'animatetransform', 'set'].includes(tag)) return void drop.push(to);
    for (const attr of Array.from(to.attributes)) if (/^on/i.test(attr.name)) to.removeAttribute(attr.name);
    keepStyle(from, to);
    if (isTag(from, 'canvas')) {
      showDrawing(from, to);
    } else if (isTag(from, 'img')) {
      const src = from.currentSrc || from.getAttribute('src') || '';
      to.removeAttribute('srcset');
      to.removeAttribute('sizes');
      to.removeAttribute('loading');
      if (src) inlineAttr(to, 'src', src);
    } else if (tag === 'source') {
      // The <img> next to it already shows the source that applied.
      const src = from.getAttribute('src');
      if (to.parentElement?.tagName.toLowerCase() === 'picture') drop.push(to);
      else if (src) inlineAttr(to, 'src', src);
    } else if (tag === 'video') {
      const poster = from.getAttribute('poster');
      if (poster) inlineAttr(to, 'poster', poster);
    } else {
      keepValue(from, to);
    }
    const style = to.getAttribute('style');
    if (style && /url\(/i.test(style)) {
      jobs.push(inlineUrls(style, document.baseURI, toDataUrl).then((s) => to.setAttribute('style', s)));
    }
  });
  for (const el of drop) el.remove();
  await Promise.all(jobs);
};

export const attrs = (el: Element): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const a of Array.from(el.attributes)) if (!/^on/i.test(a.name)) out[a.name] = a.value;
  return out;
};

/**
 * Returns the rendered story as static HTML plus the CSS that applies to it, with
 * fonts and images inlined as data URIs and no script anywhere, and the addresses of those that did
 * not load in `timeout` ms (for all of them together).
 */
export async function snapshotStory({
  portals,
  area,
  timeout,
}: StoryArea & { timeout: number }): Promise<{ snapshot: Snapshot; late: string[] }> {
  const { toDataUrl, late } = fileLoader(timeout);
  const root = document.getElementById('storybook-root');
  // What the story portalled to the body is in the screenshot, so it is in the snapshot too, in the page's order:
  // what is above the root moves it down.
  const sources = root ? Array.from(document.body.children).filter((el, n) => el === root || portals.includes(n)) : [document.body];
  // Font files are most of a snapshot's weight, and Storybook ships its own for its interface.
  // Keep only the @font-face rules for families the story's elements actually ask for.
  const usedFamilies = fontFamilies(sources);
  // Not awaited yet: all files share one time limit, so one that never comes must not hold up the others.
  const sheets = Promise.all(
    [...Array.from(document.styleSheets), ...document.adoptedStyleSheets].map((sheet) => sheetCss(sheet, usedFamilies, toDataUrl)),
  );

  const clones = sources.map((el) => el.cloneNode(true)).filter((el) => el instanceof Element);
  const live = sources.flatMap((el) => [el, ...Array.from(el.querySelectorAll('*'))]);
  const copy = clones.flatMap((el) => [el, ...Array.from(el.querySelectorAll('*'))]);
  await makeStatic(live, copy, toDataUrl);
  const css = (await sheets).flatMap((text) => (text?.trim() ? text : []));

  // What the screenshot shows: a root without a size of its own is not captured alone, but as the whole page.
  const { scrollWidth, scrollHeight } = document.documentElement;
  const box = root?.getBoundingClientRect();
  let shown = area ?? { x: 0, y: 0, width: scrollWidth, height: scrollHeight };
  if (!area && box && box.width > 1 && box.height > 1) {
    const [x, y] = [Math.floor(box.left + scrollX), Math.floor(box.top + scrollY)];
    shown = { x, y, width: Math.ceil(box.right + scrollX) - x, height: Math.ceil(box.bottom + scrollY) - y };
  }
  const snapshot = {
    html: clones.map((el) => (root ? el.outerHTML : el.innerHTML)).join(''),
    css,
    htmlAttrs: attrs(document.documentElement),
    bodyAttrs: attrs(document.body),
    w: shown.width,
    h: shown.height,
    page: { x: shown.x, y: shown.y, w: innerWidth, h: innerHeight },
  };
  return { snapshot, late };
}
