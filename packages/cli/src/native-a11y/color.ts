// Colors: parsing React Native color strings and WCAG 2.x contrast.

export type Rgb = {
  r: number;
  g: number;
  b: number;
};

export type Rgba = {
  /** 0..1 */
  a: number;
} & Rgb;

const NAMED: Record<string, string> = {
  black: '#000000',
  white: '#ffffff',
  red: '#ff0000',
  green: '#008000',
  blue: '#0000ff',
  gray: '#808080',
  grey: '#808080',
  silver: '#c0c0c0',
  yellow: '#ffff00',
  orange: '#ffa500',
  purple: '#800080',
  navy: '#000080',
  teal: '#008080',
  maroon: '#800000',
  lime: '#00ff00',
  aqua: '#00ffff',
  cyan: '#00ffff',
  fuchsia: '#ff00ff',
  magenta: '#ff00ff',
  olive: '#808000',
  lightgray: '#d3d3d3',
  lightgrey: '#d3d3d3',
  darkgray: '#a9a9a9',
  darkgrey: '#a9a9a9',
  dimgray: '#696969',
  dimgrey: '#696969',
  gainsboro: '#dcdcdc',
  whitesmoke: '#f5f5f5',
  transparent: '#00000000',
};

/** `hsl(hue in degrees, saturation%, lightness%)`, rounded as React Native does. */
function hslToRgb(hue: number, saturation: number, lightness: number): Rgb {
  const l = lightness / 100;
  const a = (saturation / 100) * Math.min(l, 1 - l);
  const channelAt = (n: number) => {
    const k = (n + (((hue % 360) + 360) % 360) / 30) % 12;
    return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
  };
  return { r: channelAt(0), g: channelAt(8), b: channelAt(4) };
}

/** A React Native color string as RGBA; null for what JS cannot resolve (PlatformColor, unknown names). */
export function parseColor(input: string | undefined | null): Rgba | null {
  if (!input) return null;
  const s = input.trim().toLowerCase();
  if (NAMED[s]) return parseColor(NAMED[s]);
  const [, digits] = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(s) ?? [];
  if (digits) {
    const hex = digits.length <= 4 ? digits.replace(/./g, '$&$&') : digits;
    const n = (i: number) => parseInt(hex.slice(i, i + 2), 16);
    return { r: n(0), g: n(2), b: n(4), a: hex.length === 8 ? n(6) / 255 : 1 };
  }
  const [, model, list = ''] = /^(rgb|hsl)a?\(([^)]+)\)$/.exec(s) ?? [];
  const [r, g, b, alpha = '1'] = list.split(/[\s,/]+/).filter(Boolean);
  if (!r || !g || !b) return null;
  const ch = (p: string) => (p.endsWith('%') ? (parseFloat(p) * 255) / 100 : parseFloat(p));
  const a = alpha.endsWith('%') ? parseFloat(alpha) / 100 : parseFloat(alpha);
  const rgb = model === 'hsl' ? hslToRgb(parseFloat(r), parseFloat(g), parseFloat(b)) : { r: ch(r), g: ch(g), b: ch(b) };
  const out = { ...rgb, a };
  return Object.values(out).every(Number.isFinite) ? out : null;
}

/** `fg` with alpha (and an extra opacity) painted over an opaque `bg`. */
export function composite(fg: Rgba, bg: Rgb, opacity = 1): Rgb {
  const a = fg.a * opacity;
  return { r: fg.r * a + bg.r * (1 - a), g: fg.g * a + bg.g * (1 - a), b: fg.b * a + bg.b * (1 - a) };
}

/** A color channel, 0..255, in linear light. */
export function channel(c: number): number {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

/** WCAG 2.x relative luminance. */
function luminance(c: Rgb): number {
  return 0.2126 * channel(c.r) + 0.7152 * channel(c.g) + 0.0722 * channel(c.b);
}

/** WCAG 2.x contrast ratio, 1..21. */
export function contrastRatio(a: Rgb, b: Rgb): number {
  const [la, lb] = [luminance(a), luminance(b)];
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

export function distance(a: Rgb, b: Rgb): number {
  return Math.hypot(a.r - b.r, a.g - b.g, a.b - b.b);
}

export function hex(c: Rgb): string {
  const h = (v: number) =>
    Math.round(Math.min(255, Math.max(0, v)))
      .toString(16)
      .padStart(2, '0');
  return `#${h(c.r)}${h(c.g)}${h(c.b)}`;
}
