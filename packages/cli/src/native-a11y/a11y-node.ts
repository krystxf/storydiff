// One element in the results of the React Native accessibility checks (check.ts): what names it, how the
// report shows it, and where it is on the screenshot.

import type { CheckOptions, NativeA11yNode, NativeElement, NativeFrame, PixelRect } from './types.ts';

/**
 * What names the element in a target, the most stable first, so that a wrapper View added above
 * it does not make its issues look new:
 *   1. its testID or nativeID: `RCTText#price`;
 *   2. its text, or the name assistive technology reads, with its role or host type:
 *      `button "Save"`, `RCTText "Total"`;
 *   3. its host path, from the nearest ancestor with an id when there is one:
 *      `RCTView#toolbar > RCTView > RCTView`, else from the story root.
 */
function targetOf(e: NativeElement): string {
  const id = e.testID ?? e.nativeID;
  if (id) return `${e.hostType}#${id}`;
  const words = e.kind === 'text' ? e.text : e.kind === 'input' ? e.name || (e.placeholder ?? '') : e.name;
  if (words.trim()) return `${(e.kind !== 'text' && e.role) || e.hostType} ${quote(words, 40)}`;
  const steps = e.path.split(' > ');
  const anchor = steps.findLastIndex((step) => step.includes('#'));
  return anchor > 0 ? steps.slice(anchor).join(' > ') : e.path;
}

export function quote(s: string, max = 80): string {
  const t = s.replace(/\s+/g, ' ').trim();
  return JSON.stringify(t.length > max ? `${t.slice(0, max - 1)}…` : t);
}

/** A short, HTML-like description of the element for the report's code line. */
function describe(e: NativeElement): string {
  const attrs: string[] = [];
  if (e.kind === 'text') {
    if (e.color) attrs.push(`color="${e.color}"`);
    if (e.fontSize) attrs.push(`fontSize=${e.fontSize}`);
    if (e.fontWeight) attrs.push(`fontWeight=${e.fontWeight}`);
    return `<${e.hostType} ${attrs.join(' ')}>${e.text.slice(0, 120)}</${e.hostType}>`.replace(' >', '>');
  }
  if (e.role) attrs.push(`role="${e.role}"`);
  if (e.label !== undefined) attrs.push(`accessibilityLabel=${quote(e.label)}`);
  if (e.kind === 'input' && e.placeholder) attrs.push(`placeholder=${quote(e.placeholder)}`);
  if (e.kind === 'input' && e.labelledBy) attrs.push(`accessibilityLabelledBy=${quote(e.labelledBy.join(' '))}`);
  if (e.accessible !== undefined) attrs.push(`accessible={${e.accessible}}`);
  if (e.name) attrs.push(`name=${quote(e.name)}`);
  const f = e.frame;
  attrs.push(`frame="${round(f.x)},${round(f.y)} ${round(f.width)}×${round(f.height)}"`);
  return `<${e.hostType} ${attrs.join(' ')} />`.slice(0, 300);
}

export const round = (n: number) => Math.round(n * 10) / 10;

export function toPixels(f: NativeFrame, o: CheckOptions): PixelRect {
  const ox = o.origin?.x ?? 0;
  const oy = o.origin?.y ?? 0;
  return { x: (f.x + ox) * o.scale, y: (f.y + oy) * o.scale, width: f.width * o.scale, height: f.height * o.scale };
}

export function node(e: NativeElement, o: CheckOptions, failureSummary: string): NativeA11yNode {
  const r = toPixels(e.frame, o);
  const rect = { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) };
  return { target: [targetOf(e)], html: describe(e), failureSummary: failureSummary.slice(0, 600), rect };
}
