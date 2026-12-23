// Accessibility checks for one React Native story, from the element information the in-app probe
// reports (probe.ts) and the story's screenshot. Returns the shape capture saves for web stories
// (A11yResults in ../lib.ts), so the report's panel and its "new" marks work unchanged. Each node
// also carries `rect`, the element's frame in screenshot pixels: a native story has no DOM snapshot
// to outline in, so the report draws that rectangle over the screenshot instead.
//
// The checks, and nothing that is guessed from pixels alone:
//   native-text-contrast     WCAG 1.4.3: colors measured in the screenshot inside each text frame
//   native-touchable-name    WCAG 4.1.2: a touchable VoiceOver/TalkBack would read no name for
//   native-input-name        WCAG 4.1.2: a text input without a label (a placeholder only: review)
//   native-image-name        WCAG 1.1.1: an image marked accessible without a name
//   native-target-size       WCAG 2.5.8: a touch area under 24×24 (with the spacing exception)
//   native-target-size-hig   Apple HIG 44×44 pt / Material 48×48 dp, as a minor issue
//
// No imports outside this folder and no dependencies: the React Native GitHub Action runs it from a
// copy of the repository with only packages/native-core installed.

import { node, quote, round, toPixels } from './a11y-node.ts';
import { composite, contrastRatio, distance, hex, parseColor, type Rgb, type Rgba } from './color.ts';
import { measureTextColors, offBlend, type ColorMeasurement, type Image } from './measure.ts';
import { Collector } from './rules.ts';
import type {
  CheckOptions,
  NativeA11yResults,
  NativeElement,
  NativeFrame,
  NativeInputElement,
  NativeTextElement,
  NativeTouchableElement,
  NativeTree,
} from './types.ts';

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

function checkContrast(e: NativeTextElement, img: Image, o: CheckOptions, out: Collector, texts: NativeTextElement[]) {
  if (!e.text.trim() || e.disabled) return; // nothing to read; inactive controls are exempt
  const m = measureTextColors(img, toPixels(e.frame, o));
  const declaredColor = e.mixedColors ? null : parseColor(e.color);
  // Invisible on purpose (opacity 0, a transparent color): nothing to read, as axe skips hidden text.
  const isHidden = (declaredColor?.a ?? 1) * (e.opacity ?? 1) < INVISIBLE;
  if (isHidden && !mayBeDrawn(e, declaredColor, m, texts)) return;
  if (m.status === 'undetermined' && m.code === 'no-text' && m.bg && declaredColor) {
    // Nothing differs from the background, and the declared color says why: it is the background.
    const expected = composite(declaredColor, m.bg, e.opacity ?? 1);
    if (distance(expected, m.bg) <= 10) {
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
    out.add('incomplete', 'native-text-contrast', node(e, o, `Could not measure the contrast: ${m.reason}.`));
    return;
  }
  let fg: Rgb = m.fg;
  const notes: string[] = [];
  const declared = declaredColor;
  if (declared) {
    // What the declared color looks like on the measured background, after alpha and opacity.
    const expected = composite(declared, m.bg, e.opacity ?? 1);
    if (distance(expected, m.fg) <= 24) {
      notes.push(`matches the declared color ${e.color}${(e.opacity ?? 1) < 1 ? ` at opacity ${Math.round(e.opacity! * 100) / 100}` : ''}`);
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
  const isLarge = isSizeKnown && isLargeText(e.fontSize!, e.fontWeight);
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

/** One story being checked. */
type StoryCheck = { tree: NativeTree; platform: 'ios' | 'android'; o: CheckOptions; out: Collector };

/** What is touched: a touchable, or a text input (touching it focuses it). */
type Target = NativeTouchableElement | NativeInputElement;

/**
 * A text input's name. Its own label names it; on Android, so does a Text that
 * accessibilityLabelledBy points at (labelFor; React Native passes it on Android only). A
 * placeholder is read while the field is empty, but it is not a label (WAI forms tutorial: "not a
 * replacement for labels"; Apple HIG: it "disappears when people start typing"), though Android
 * recommends it as a hint: so it asks for review, not a violation.
 */
function checkInputName(e: NativeInputElement, { tree, platform, o, out }: StoryCheck) {
  if (e.name.trim()) return;
  const labels = (e.labelledBy ?? []).flatMap((id) =>
    tree.elements.filter((l): l is NativeTextElement => l.kind === 'text' && l.nativeID === id && !!l.text.trim()),
  );
  if (labels.length && platform === 'android') return;
  const reasons: string[] = [];
  if (labels.length) {
    reasons.push(`accessibilityLabelledBy points at ${quote(labels.map((l) => l.text).join(' '))}, but it names a field on Android only`);
  }
  if (e.placeholder) {
    reasons.push(`only its placeholder ${quote(e.placeholder)} names it: read while the field is empty, but gone once something is typed`);
  }
  if (reasons.length) {
    out.add('incomplete', 'native-input-name', node(e, o, `No accessibilityLabel: ${reasons.join('; ')}. Set accessibilityLabel.`));
    return;
  }
  out.add(
    'violations',
    'native-input-name',
    node(e, o, 'No accessibilityLabel, label or placeholder: assistive technology announces a text field without a name.'),
  );
}

/** The touch area: the frame grown by hitSlop. */
function touchArea(e: Target): NativeFrame {
  const s = e.hitSlop ?? {};
  return {
    x: e.frame.x - (s.left ?? 0),
    y: e.frame.y - (s.top ?? 0),
    width: e.frame.width + (s.left ?? 0) + (s.right ?? 0),
    height: e.frame.height + (s.top ?? 0) + (s.bottom ?? 0),
  };
}

function circleHitsRect(cx: number, cy: number, radius: number, r: NativeFrame): boolean {
  const nx = Math.max(r.x, Math.min(cx, r.x + r.width));
  const ny = Math.max(r.y, Math.min(cy, r.y + r.height));
  return Math.hypot(cx - nx, cy - ny) < radius;
}

function checkTargets(targets: Target[], o: CheckOptions, platform: 'ios' | 'android', out: Collector) {
  const areas = targets.map(touchArea);
  const isUndersized = (a: NativeFrame) => a.width < 24 || a.height < 24;
  const hig = platform === 'android' ? 48 : 44;
  const unit = platform === 'android' ? 'dp' : 'pt';
  targets.forEach((e, i) => {
    const a = touchArea(e);
    const size = `${round(a.width)}×${round(a.height)} ${unit}${e.hitSlop ? ' with hitSlop' : ''}`;
    if (isUndersized(a)) {
      // WCAG 2.5.8 spacing exception: a 24-diameter circle on the target's center must not
      // intersect another target, nor the circle of another undersized target.
      const cx = a.x + a.width / 2;
      const cy = a.y + a.height / 2;
      const isCrowded = areas.some((b, j) => {
        if (j === i) return false;
        if (circleHitsRect(cx, cy, 12, b)) return true;
        return isUndersized(b) && Math.hypot(cx - (b.x + b.width / 2), cy - (b.y + b.height / 2)) < 24;
      });
      if (isCrowded) {
        out.add('violations', 'native-target-size', node(e, o, `Touch area ${size}: under 24×24 and too close to another target.`));
        return;
      }
      out.add(
        'violations',
        'native-target-size-hig',
        node(
          e,
          o,
          `Touch area ${size}: under 24×24 but far enough from other targets for WCAG 2.5.8; under the ${hig}×${hig} ${unit} platform minimum.`,
        ),
      );
      return;
    }
    if (a.width < hig || a.height < hig) {
      out.add(
        'violations',
        'native-target-size-hig',
        node(e, o, `Touch area ${size}, under the ${hig}×${hig} ${unit} platform minimum. Grow it or add hitSlop.`),
      );
    }
  });
}

/** Check one story. `img` is the screenshot capture took, decoded; `options.scale` its pixels per point. */
export function checkNativeA11y(tree: NativeTree, img: Image, options: CheckOptions): NativeA11yResults {
  const out = new Collector();
  const platform = options.platformTarget ?? (tree.platform === 'android' ? 'android' : 'ios');
  const onScreen = (f: NativeFrame) => f.width > 0 && f.height > 0;

  const texts = tree.elements.filter((e): e is NativeTextElement => e.kind === 'text' && onScreen(e.frame));
  for (const e of texts) checkContrast(e, img, options, out, texts);
  const reachable = (e: NativeElement) => !e.hidden && !e.insideAccessible && onScreen(e.frame);
  for (const e of tree.elements) {
    if (e.kind === 'touchable' && reachable(e) && !e.name.trim()) {
      if (e.nativeChildren?.length) {
        // An SF Symbol (iOS) or another native view may supply a label that JS cannot see.
        out.add(
          'incomplete',
          'native-touchable-name',
          node(
            e,
            options,
            `No accessibilityLabel and no text inside, but it contains ${e.nativeChildren.join(', ')}, which may supply a name natively (SF Symbols do on iOS). Check with VoiceOver, or set accessibilityLabel.`,
          ),
        );
      } else {
        out.add(
          'violations',
          'native-touchable-name',
          node(e, options, 'No accessibilityLabel and no text inside: assistive technology announces it without a name.'),
        );
      }
    }
    if (e.kind === 'image' && reachable(e) && (e.accessible === true || e.role === 'image' || e.role === 'img') && !e.name.trim()) {
      out.add('violations', 'native-image-name', node(e, options, 'Marked accessible but has no accessibilityLabel.'));
    }
  }
  for (const e of tree.elements) {
    if (e.kind === 'input' && reachable(e)) checkInputName(e, { tree, platform, o: options, out });
  }
  const targets = tree.elements.filter(
    (e): e is Target => (e.kind === 'touchable' || e.kind === 'input') && !e.hidden && !e.disabled && onScreen(e.frame),
  );
  checkTargets(targets, options, platform, out);
  return out.results();
}
