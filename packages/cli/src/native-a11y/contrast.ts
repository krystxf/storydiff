// The contrast check of the React Native accessibility checks (check.ts), WCAG 1.4.3: the colors measured
// in the screenshot (measure.ts), next to the ones the text declares.

import { node, toPixels } from './a11y-node.ts';
import { composite, contrastRatio, distance, hex, parseColor, type Rgb, type Rgba } from './color.ts';
import { measureTextColors, offBlend, type ColorMeasurement, type Image } from './measure.ts';
import type { Collector } from './rules.ts';
import type { CheckOptions, NativeFrame, NativeTextElement } from './types.ts';

/** Text whose color alpha times opacity is under this is not drawn at all. */
const INVISIBLE = 0.01;
/** Glyph cores at most this many screenshot pixels wide may not reach the declared color. */
const THIN_STROKE = 2;

/** WCAG large text: 18 pt (24 px), or 14 pt (18.66 px) bold. React Native sizes are pt/dp. */
export function isLargeText(fontSize: number, fontWeight?: string): boolean {
  const w = fontWeight === 'bold' ? 700 : parseInt(fontWeight ?? '400', 10) || 400;
  return fontSize >= 24 || (fontSize >= 18.66 && w >= 700);
}

const fmt = (n: number) => (Math.floor(n * 100) / 100).toFixed(2);

const overlap = (a: NativeFrame, b: NativeFrame) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/**
 * Whether text that its props say is invisible is on the screen all the same: a fade-in that runs
 * natively leaves opacity 0 in the props. The pixels can be its own when they are its color, at any
 * opacity, and no visible text is in the same place (two labels that swap). They can also be a spinner's
 * over a hidden label, so such text is never more than something to review.
 */
function mayBeDrawn(e: NativeTextElement, declared: Rgba | null, m: ColorMeasurement, texts: NativeTextElement[]): boolean {
  if (m.status !== 'measured' || !declared || declared.a < INVISIBLE) return false;
  if (offBlend(m.fg, blendPoints(m.bg, composite(declared, m.bg, 1))) > 12) return false;
  return !texts.some((t) => t !== e && (t.opacity ?? 1) >= INVISIBLE && overlap(t.frame, e.frame));
}

export function checkContrast(e: NativeTextElement, img: Image, o: CheckOptions, out: Collector, texts: NativeTextElement[]) {
  if (!e.text.trim() || e.disabled) return; // nothing to read; inactive controls are exempt
  const m = measureTextColors(img, toPixels(e.frame, o));
  const declaredColor = e.mixedColors ? null : parseColor(e.color);
  // Invisible on purpose (opacity 0, a transparent color): nothing to read, as axe skips hidden text.
  const isHidden = (declaredColor?.a ?? 1) * (e.opacity ?? 1) < INVISIBLE;
  if (isHidden && !mayBeDrawn(e, declaredColor, m, texts)) return;
  if (m.status === 'undetermined' && m.code === 'no-text' && m.bg && declaredColor) {
    // Nothing differs from the background, and the declared color says why: it is the background.
    const expected = composite(declaredColor, m.bg, e.opacity ?? 1);
    // Not when the text was given another background: something of the text's color covers both.
    const declaredBg = parseColor(e.backgroundColor);
    const isCovered = declaredBg?.a === 1 && distance(declaredBg, m.bg) > 10;
    if (distance(expected, m.bg) <= 10 && !isCovered) {
      const ratio = contrastRatio(expected, m.bg);
      out.add(
        'violations',
        'native-text-contrast',
        node(
          e,
          o,
          `Contrast ${fmt(ratio)}:1: the text (declared ${e.color}) is drawn in the background color ${hex(m.bg)} and cannot be seen.`,
        ),
      );
      return;
    }
  }
  if (m.status === 'undetermined') {
    if (m.code === 'offscreen') return; // mostly off the screenshot, or too small to measure
    out.add('incomplete', 'native-text-contrast', node(e, o, `Could not measure the contrast: ${m.reason}.`));
    return;
  }
  let fg: Rgb = m.fg;
  const notes: string[] = [];
  const declared = declaredColor;
  if (declared) {
    // What the declared color looks like on the measured background, after alpha and opacity.
    const opacity = e.opacity ?? 1;
    const expected = composite(declared, m.bg, opacity);
    if (distance(expected, m.fg) <= 24) {
      notes.push(`matches the declared color ${e.color}${opacity < 1 ? ` at opacity ${Math.round(opacity * 100) / 100}` : ''}`);
    } else if (
      m.strokeWidth <= THIN_STROKE &&
      offBlend(m.fg, blendPoints(m.bg, expected)) <= 12 &&
      contrastRatio(expected, m.bg) > contrastRatio(m.fg, m.bg)
    ) {
      // Hairline glyphs never reach the declared color: the declared one is the truth. Thicker
      // strokes do reach it, so a lighter color there is real (an animated opacity, an overlay).
      fg = expected;
      notes.push(`thin strokes (${m.strokeWidth} px): measured ${hex(m.fg)}, used the declared ${e.color}`);
    } else {
      notes.push(`declared ${e.color} but the screen shows ${hex(m.fg)} (opacity, a tint, or something drawn over it)`);
    }
  }
  const ratio = contrastRatio(fg, m.bg);
  const isSizeKnown = e.fontSize !== undefined;
  const isLarge = e.fontSize !== undefined && isLargeText(e.fontSize, e.fontWeight);
  const need = isLarge ? 3 : 4.5;
  const what = isSizeKnown
    ? `${isLarge ? 'large' : 'normal'} text, ${e.fontSize}pt${e.fontWeight ? ` weight ${e.fontWeight}` : ''}`
    : 'font size unknown';
  const summary = `Contrast ${fmt(ratio)}:1 (text ${hex(fg)} on ${hex(m.bg)}), needs ${need}:1 for ${what}${notes.length ? `; ${notes.join('; ')}` : ''}.`;
  if (ratio >= need) return;
  if (isHidden) {
    const review = 'Its props say opacity 0: ignore this if something else is drawn there, like a spinner.';
    out.add('incomplete', 'native-text-contrast', node(e, o, `${summary} ${review}`));
    return;
  }
  if (!isSizeKnown && ratio >= 3) {
    out.add('incomplete', 'native-text-contrast', node(e, o, `${summary} Passes if the text is large.`));
    return;
  }
  out.add('violations', 'native-text-contrast', node(e, o, summary));
}

function blendPoints(bg: Rgb, fg: Rgb): Rgb[] {
  const out: Rgb[] = [];
  for (let i = 0; i <= 48; i++) {
    const t = i / 48;
    out.push({ r: bg.r + (fg.r - bg.r) * t, g: bg.g + (fg.g - bg.g) * t, b: bg.b + (fg.b - bg.b) * t });
  }
  return out;
}
