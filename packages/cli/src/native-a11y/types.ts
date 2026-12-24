// The element information the React Native accessibility checks take: one story's tree, as the
// in-app probe (probe.ts) reports it, their options, and the results they give. Frames are in points
// (dp on Android), window coordinates. Types only, and no imports: the app's bundle (probe.ts), the
// capture script and the CLI all use this file.

export type NativeFrame = {
  x: number;
  y: number;
  width: number;
  height: number;
};

type Insets = {
  top?: number;
  left?: number;
  bottom?: number;
  right?: number;
};

/** How to lay out a story that is higher than the screen, in points: how high its view is, and how far it is moved down (up when negative). */
export type Stretch = { height: number; shift: number };

export type ElementBase = {
  /** Unique within the tree. */
  id: string;
  /** The host component, e.g. RCTView, RCTText, RCTImageView. */
  hostType: string;
  /** Host components from the story root down, with `#testID` (else `#nativeID`) where one has it, e.g. "Story > RCTView#card > RCTText". */
  path: string;
  /** Its testID. */
  testID?: string;
  frame: NativeFrame;
  /** Inside an element hidden from assistive technology (aria-hidden, accessibilityElementsHidden, ...). */
  hidden?: boolean;
  /** Inside an accessible element: on iOS, VoiceOver does not focus it separately. */
  insideAccessible?: boolean;
  /** Disabled, or inside a disabled control (WCAG exempts inactive components from contrast). */
  disabled?: boolean;
  /** The product of its own and its ancestors' style opacity, when not 1. */
  opacity?: number;
  /** Its nativeID (or id), which accessibilityLabelledBy refers to. */
  nativeID?: string;
};

export type NativeTextElement = {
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
} & ElementBase;

type NativeA11yProps = {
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
};

export type NativeTouchableElement = {
  kind: 'touchable';
} & ElementBase &
  NativeA11yProps;

/** A TextInput. Its `name` is its own label only: what it holds is its value, not its name. */
export type NativeInputElement = {
  kind: 'input';
  placeholder?: string;
  /** accessibilityLabelledBy / aria-labelledby: nativeIDs of the elements that label it (Android). */
  labelledBy?: string[];
} & ElementBase &
  NativeA11yProps;

type NativeImageElement = {
  kind: 'image';
} & ElementBase &
  NativeA11yProps;

export type NativeElement = NativeTextElement | NativeTouchableElement | NativeInputElement | NativeImageElement;

export type NativeTree = {
  source: 'rn-fiber-probe';
  platform: string;
  storyId: string;
  /** The size of the app's root view, in points: the screenshot's width over it is its scale. */
  window?: { width: number; height: number };
  /** The view that Storybook draws the story in: the window without the status bar and the home indicator. */
  area?: NativeFrame;
  /** The story's main vertical scroll view, the tallest one: its own height, and that of what it scrolls. */
  scroll?: { height: number; content: number };
  elements: NativeElement[];
};

export type CheckOptions = {
  /** Screenshot pixels per point (3 on most iPhones). */
  scale: number;
  /** Where the app's coordinates start on the screenshot, in points (default 0, 0). */
  origin?: { x: number; y: number };
  /** Touch target guideline: Apple HIG (44 pt) or Material (48 dp). Default from tree.platform. */
  platformTarget?: 'ios' | 'android';
};

/** A rectangle in screenshot pixels. */
export type PixelRect = {
  x: number;
  y: number;
  width: number;
  height: number;
};

/**
 * One element of a rule, in the shape of axe's nodes (A11yNode in ../report.ts), plus where it is on
 * the screenshot: a native story has no DOM to outline in, so the report draws `rect` instead.
 */
export type NativeA11yNode = {
  /**
   * One entry, what names the element: `RCTView#save` by its testID or nativeID, else
   * `button "Save"` by its role (or host type) and its text or name, else its host path from the
   * nearest ancestor with an id (or from the story root), e.g. `RCTView#toolbar > RCTView`.
   */
  target: [string];
  html: string;
  failureSummary: string;
  rect: PixelRect;
};

export type NativeA11yRule = {
  id: string;
  impact: 'critical' | 'serious' | 'moderate' | 'minor';
  help: string;
  helpUrl: string;
  /** The first 20 elements, for the report. */
  nodes: NativeA11yNode[];
  /**
   * Only when there are more than `nodes` holds: every element's target (`target[0]`), in the same
   * order, so that telling new issues from existing ones can compare them all. The 21st element of
   * the base is then not "new" in a head where an earlier one was fixed.
   */
  allTargets?: string[];
};

/** The shape capture saves for a web story (A11yResults in ../report.ts). */
export type NativeA11yResults = {
  violations: NativeA11yRule[];
  /** "Needs review": what the checks could not decide. */
  incomplete: NativeA11yRule[];
};
