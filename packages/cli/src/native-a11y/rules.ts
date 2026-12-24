// The rules of the React Native accessibility checks, and what the checks (check.ts) found by rule.

import type { NativeA11yNode, NativeA11yResults, NativeA11yRule } from './types.ts';

const MAX_NODES_PER_RULE = 20;

/** The rules, by id: ids distinct from axe's, so a report never mixes the two up. */
export const RULES = {
  'native-text-contrast': {
    impact: 'serious',
    help: 'Text must have a contrast ratio of at least 4.5:1 (3:1 for large text) against its background (WCAG 1.4.3). Colors measured in the screenshot.',
    helpUrl: 'https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html',
  },
  'native-touchable-name': {
    impact: 'critical',
    help: 'Touchable elements must have an accessible name: VoiceOver and TalkBack read nothing useful for this one (WCAG 4.1.2). Add accessibilityLabel.',
    helpUrl: 'https://www.w3.org/WAI/WCAG22/Understanding/name-role-value.html',
  },
  'native-input-name': {
    impact: 'critical',
    help: 'Text inputs must have an accessible name (WCAG 4.1.2): a placeholder is not a label, it is gone once something is typed. Add accessibilityLabel, or on Android accessibilityLabelledBy pointing at a Text.',
    helpUrl: 'https://www.w3.org/WAI/WCAG22/Understanding/name-role-value.html',
  },
  'native-image-name': {
    impact: 'serious',
    help: 'An image exposed to assistive technology (accessible or role="image") must have an accessible name (WCAG 1.1.1). Add accessibilityLabel, or drop accessible to keep it decorative.',
    helpUrl: 'https://www.w3.org/WAI/WCAG22/Understanding/non-text-content.html',
  },
  'native-target-size': {
    impact: 'serious',
    help: 'Touch targets must be at least 24×24 (hitSlop counts), or far enough from other targets (WCAG 2.5.8).',
    helpUrl: 'https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html',
  },
  'native-target-size-hig': {
    impact: 'minor',
    help: 'Touch targets should be at least 44×44 pt on iOS (Apple Human Interface Guidelines) and 48×48 dp on Android (Material Design); hitSlop counts.',
    helpUrl: 'https://developer.apple.com/design/human-interface-guidelines/accessibility#Mobile-considerations',
  },
} as const;

type RuleId = keyof typeof RULES;

export class Collector {
  violations = new Map<RuleId, NativeA11yNode[]>();
  incomplete = new Map<RuleId, NativeA11yNode[]>();
  add(kind: 'violations' | 'incomplete', id: RuleId, node: NativeA11yNode) {
    const map = this[kind];
    const nodes = map.get(id);
    if (nodes) nodes.push(node);
    else map.set(id, [node]);
  }
  results(): NativeA11yResults {
    const rules = (map: Map<RuleId, NativeA11yNode[]>): NativeA11yRule[] =>
      [...map].map(([id, nodes]) => {
        const all = distinctTargets(nodes);
        return {
          id,
          impact: RULES[id].impact,
          help: RULES[id].help,
          helpUrl: RULES[id].helpUrl,
          // The report shows the first ones; new-versus-existing needs every target.
          nodes: all.slice(0, MAX_NODES_PER_RULE),
          ...(all.length > MAX_NODES_PER_RULE && { allTargets: all.map((n) => n.target[0]) }),
        };
      });
    return { violations: rules(this.violations), incomplete: rules(this.incomplete) };
  }
}

/**
 * The report tells a new issue from one the base had by rule and target, so a target names one
 * element: elements that would share one (two unnamed icon buttons side by side) get " (2)", " (3)"
 * in their order on screen. A third such button in the head is then new; the first two are not.
 */
function distinctTargets(nodes: NativeA11yNode[]): NativeA11yNode[] {
  const seen = new Map<string, number>();
  return nodes.map((n) => {
    const t = n.target[0];
    const count = (seen.get(t) ?? 0) + 1;
    seen.set(t, count);
    return count === 1 ? n : { ...n, target: [`${t} (${count})`] };
  });
}
