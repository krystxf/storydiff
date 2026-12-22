// SPIKE. The element information the native accessibility checks take: one story's tree, as the
// in-app probe (probe.ts) reports it. Frames are in points (dp on Android), window coordinates.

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
  elements: NativeElement[];
}
