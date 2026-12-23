/* oxlint-disable typescript/no-unsafe-argument, typescript/no-unsafe-type-assertion */
// The story as static HTML and CSS, for the report's "Rendered" view.

import type { Snapshot } from '../../lib.ts';
import type { StoryArea } from './story-area.ts';

/**
 * Runs inside the story page (Playwright serializes it, so it must not use anything from this
 * file). Returns the rendered story as static HTML plus the CSS that applies to it, with
 * fonts and images inlined as data URIs and no script anywhere, and the addresses of those that did
 * not load in `timeout` ms (for all of them together).
 */
export async function snapshotStory({
  portals,
  area,
  timeout,
}: StoryArea & { timeout: number }): Promise<{ snapshot: Snapshot; late: string[] }> {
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
