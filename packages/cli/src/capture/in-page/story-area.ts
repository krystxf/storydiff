// Where a story draws: its root, and what it renders outside it.
//
// All of this runs inside the story's page. runInPage() sends everything that this file exports there, and nothing
// else: so nothing here is imported, and everything is exported (ESLint checks that).

/** A rectangle in CSS pixels, from the top left of the page. */
type Area = { x: number; y: number; width: number; height: number };
/** What a screenshot covers: the indexes (in document.body.children) of what the story rendered outside its root, and the area. */
export type StoryArea = { portals: number[]; area: Area | null };

type Box = { left: number; top: number; right: number; bottom: number };

export const MAX_ELEMENTS = 5000;
/** CSS pixels: a carousel that hides nothing must not make a picture of a hundred screens. */
export const MAX_WIDTH = 6400;

/** Whether a child of the body is Storybook's, not the story's. */
export const own = (el: Element): boolean =>
  ['SCRIPT', 'STYLE', 'LINK', 'META', 'NOSCRIPT', 'TEMPLATE'].includes(el.tagName) ||
  el.id.startsWith('storybook-') || // the root, docs, highlights
  el.classList.contains('sb-wrapper'); // the loading, no-preview and error screens

/** In a box of 1×1 px that cuts its content off, as live regions are hidden: nobody sees it. */
export const forScreenReaders = (e: Element, top: Element): boolean => {
  const { width, height } = e.getBoundingClientRect();
  if (width > 0 && height > 0 && width <= 1 && height <= 1 && getComputedStyle(e).overflow !== 'visible') return true;
  const { position } = getComputedStyle(e);
  if (position === 'fixed') return false; // no box around it cuts it off
  // Only a positioned box cuts off an absolute one: the boxes between the two do not.
  const around = position === 'absolute' && e instanceof HTMLElement ? e.offsetParent : e.parentElement;
  return e !== top && !!around && top.contains(around) && forScreenReaders(around, top);
};

/** The elements below `top`, those of open shadow roots included. */
export const below = (top: Element | ShadowRoot, found: Element[] = []): Element[] => {
  for (const el of Array.from(top.children)) {
    if (found.length >= MAX_ELEMENTS) break;
    found.push(el);
    if (el.shadowRoot) below(el.shadowRoot, found);
    below(el, found);
  }
  return found;
};

export const parentOf = (el: Element): Element | null => {
  const top = el.getRootNode();
  return el.assignedSlot ?? el.parentElement ?? (top instanceof ShadowRoot ? top.host : null);
};

export const isClear = (color: string): boolean => color === 'transparent' || /^rgba\(.*, 0\)$|\/ 0\)$/.test(color);

/** Whether a style draws a box; that of an invisible layer over the page (where toasts go) does not. */
export const paints = (style: CSSStyleDeclaration): boolean =>
  !isClear(style.backgroundColor) ||
  style.backgroundImage !== 'none' ||
  ['Top', 'Right', 'Bottom', 'Left'].some((side) => {
    const border = (what: string): string => style.getPropertyValue(`border-${side.toLowerCase()}-${what}`);
    return parseFloat(border('width')) > 0 && !['none', 'hidden'].includes(border('style')) && !isClear(border('color'));
  });

export const draws = (el: Element, style: CSSStyleDeclaration): boolean =>
  ['IMG', 'svg', 'CANVAS', 'VIDEO', 'IFRAME', 'INPUT', 'TEXTAREA', 'SELECT', 'PROGRESS', 'METER', 'OBJECT', 'EMBED'].includes(el.tagName) ||
  paints(style);

/**
 * What `clip` and `clip-path` leave of an element's box: nothing for text that is for screen readers
 * only. Exact for the shapes with straight sides; the box for a circle, a path or an SVG.
 */
export const clippedBox = (style: CSSStyleDeclaration, r: Box): Box => {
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

export const overlap = (a: Box, b: Box): Box => ({
  left: Math.max(a.left, b.left),
  top: Math.max(a.top, b.top),
  right: Math.min(a.right, b.right),
  bottom: Math.min(a.bottom, b.bottom),
});

export const holdsFixed = (style: CSSStyleDeclaration): boolean =>
  style.transform !== 'none' || style.filter !== 'none' || /paint|layout|strict|content/.test(style.contain);

/** Whether an element is what a child with that position is placed in, and so can hide it. */
export const isHolder = (style: CSSStyleDeclaration, position: string): boolean =>
  position === 'fixed' ? holdsFixed(style) : position !== 'absolute' || style.position !== 'static' || holdsFixed(style);

/**
 * What is left of a box in `el` after the elements around it that hide what overflows them; null when
 * nothing is, or no more than the 1×1 px that hide a live region. `pseudo` is the style of the ::before or ::after of `el` whose box it is.
 */
export const visiblePart = (el: Element, r: Box, root: Element | null, pseudo?: CSSStyleDeclaration): Box | null => {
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
export const lines = (el: Element, style: CSSStyleDeclaration): Box[] => {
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
export const pseudoBox = (el: Element, style: CSSStyleDeclaration): Box | null => {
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
export const pseudoParts = (el: Element, root: Element | null): Box[] =>
  ['::before', '::after'].flatMap((name) => {
    const style = getComputedStyle(el, name);
    const drawn = pseudoBox(el, style);
    return (drawn && visiblePart(el, drawn, root, style)) ?? [];
  });

/**
 * Runs inside the story page. A story is captured as its root's box, unless it draws outside it:
 * dialogs, popovers and toasts are often portalled to the body, and a child can be positioned
 * outside the root, or wider than it. Finds the visible children of the body that are not
 * Storybook's own, and the area that holds them, the root and what sticks out of it (null when there
 * is none of that: the root alone is captured).
 */
export function storyArea(): StoryArea {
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

  /** Whether a box reaches out of the root's: a rounded pixel does not. */
  const sticksOut = (r: Box): boolean =>
    r.right - r.left >= 1 &&
    r.bottom - r.top >= 1 &&
    (r.left <= rootBox.left - 1 || r.top <= rootBox.top - 1 || r.right >= rootBox.right + 1 || r.bottom >= rootBox.bottom + 1);
  let isOutside = false;
  // The boxes above are those of the elements alone.
  for (const top of portals.flatMap((n) => document.body.children[n] ?? []))
    for (const el of [top, ...below(top)]) pseudoParts(el, root).forEach(add);
  // Without a size of its own the root is not what is captured: the whole page is, as it always was.
  if (root && ((rootBox.width > 1 && rootBox.height > 1) || portals.length)) {
    for (const el of below(root)) {
      const style = getComputedStyle(el);
      const boxes = lines(el, style);
      if (sticksOut(el.getBoundingClientRect()) && draws(el, style)) boxes.push(el.getBoundingClientRect());
      const parts = boxes.filter(sticksOut).flatMap((r) => visiblePart(el, r, root) ?? []);
      for (const part of [...parts, ...pseudoParts(el, root)].filter(sticksOut)) {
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
