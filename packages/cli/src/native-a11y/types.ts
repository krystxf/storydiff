// The element information the React Native accessibility checks take: one story's tree, as the
// in-app probe (probe.ts) reports it, and the results they give. Frames are in points (dp on
// Android), window coordinates. Types only, and no imports: the app's bundle (probe.ts), the
// capture script and the CLI all use this file.

export interface NativeFrame {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Insets {
  top?: number;
  left?: number;
  bottom?: number;
  right?: number;
}

interface ElementBase {
  /** Unique within the tree. */
  id: string;
  /** The host component, e.g. RCTView, RCTText, RCTImageView. */
  hostType: string;
  /** Host components from the story root down, e.g. "Story > RCTView > RCTText". */
  path: string;
  frame: NativeFrame;
  /** Inside an element hidden from assistive technology (aria-hidden, accessibilityElementsHidden, ...). */
  hidden?: boolean;
  /** Inside an accessible element: on iOS, VoiceOver does not focus it separately. */
  insideAccessible?: boolean;
  /** Disabled, or inside a disabled control (WCAG exempts inactive components from contrast). */
  disabled?: boolean;
  /** The product of its own and its ancestors' style opacity, when not 1. */
  opacity?: number;
}

export interface NativeTextElement extends ElementBase {
  kind: 'text';
  text: string;
  /** Declared style values, when the source knows them (strings as written: "#60646C", "rgba(...)"). */
  color?: string;
  fontSize?: number;
  fontWeight?: string;
  /** Its own background, else the nearest ancestor's opaque one (declared, not measured). */
  backgroundColor?: string;
  /** Nested <Text> with colors of their own: the declared color is not the whole story. */
  mixedColors?: boolean;
}

export interface NativeA11yProps {
  accessible?: boolean;
  /** accessibilityLabel / aria-label as declared. */
  label?: string;
  /** What VoiceOver/TalkBack read: the label, else the text and labels inside. */
  name: string;
  /**
   * Native components inside it (not React Native core views) that may give it a label JS cannot
   * see, e.g. an SF Symbol, which carries a localized label on iOS.
   */
  nativeChildren?: string[];
  role?: string;
  hint?: string;
  state?: Record<string, unknown>;
  hitSlop?: Insets;
}

export interface NativeTouchableElement extends ElementBase, NativeA11yProps {
  kind: 'touchable';
}

export interface NativeImageElement extends ElementBase, NativeA11yProps {
  kind: 'image';
}

export type NativeElement = NativeTextElement | NativeTouchableElement | NativeImageElement;

export interface NativeTree {
  source: 'rn-fiber-probe';
  platform: string;
  storyId: string;
  /** The size of the app's root view, in points: the screenshot's width over it is its scale. */
  window?: { width: number; height: number };
  elements: NativeElement[];
}

/** A rectangle in screenshot pixels. */
export interface PixelRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * One element of a rule, in the shape of axe's nodes (A11yNode in ../lib.ts), plus where it is on
 * the screenshot: a native story has no DOM to outline in, so the report draws `rect` instead.
 */
export interface NativeA11yNode {
  /** One entry: the element's path from the story root, with its text or name, e.g. `Story > RCTView > RCTText "Save"`. */
  target: string[];
  html: string;
  failureSummary: string;
  rect: PixelRect;
}

export interface NativeA11yRule {
  id: string;
  impact: 'critical' | 'serious' | 'moderate' | 'minor';
  help: string;
  helpUrl: string;
  nodes: NativeA11yNode[];
}

/** The shape capture saves for a web story (A11yResults in ../lib.ts). */
export interface NativeA11yResults {
  violations: NativeA11yRule[];
  /** "Needs review": what the checks could not decide. */
  incomplete: NativeA11yRule[];
}
