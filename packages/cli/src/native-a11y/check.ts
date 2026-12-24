// Accessibility checks for one React Native story, from the element information the in-app probe
// reports (probe.ts) and the story's screenshot. Returns the shape capture saves for web stories
// (A11yResults in ../report.ts), so the report's panel and its "new" marks work unchanged. Each node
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

import { node, quote } from './a11y-node.ts';
import { checkContrast } from './contrast.ts';
import type { Image } from './measure.ts';
import { Collector } from './rules.ts';
import { checkTargets, type Target } from './targets.ts';
import type {
  CheckOptions,
  NativeA11yResults,
  NativeElement,
  NativeFrame,
  NativeInputElement,
  NativeTextElement,
  NativeTree,
} from './types.ts';

/** One story being checked. */
type StoryCheck = { tree: NativeTree; platform: 'ios' | 'android'; o: CheckOptions; out: Collector };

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
