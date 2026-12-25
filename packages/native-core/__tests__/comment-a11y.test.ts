import assert from 'node:assert/strict';
import { test } from 'node:test';

import { RULES } from '../../cli/src/native-a11y/rules.ts';
import { FLAVORS } from '../scripts/platforms.ts';
import { item, render, reportOf } from './comments.ts';

test('renderComment: React Native accessibility issues are listed, and never block', () => {
  const rn = FLAVORS['react-native'];
  const rule = (id: string, targets: string[]) => ({
    id,
    impact: 'serious',
    help: 'Text must have a contrast ratio of at least 4.5:1 <WCAG>',
    helpUrl: 'https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html',
    nodes: targets.map((t) => ({
      target: [t],
      html: '',
      failureSummary: 'Contrast 2.84:1 | `x`',
      rect: { x: 0, y: 0, width: 1, height: 1 },
    })),
  });
  const a11y = (newIds: string[], ...rules: ReturnType<typeof rule>[]) => ({
    violations: rules,
    incomplete: [],
    newViolations: newIds,
    newNodes: newIds.length ? 1 : 0,
  });
  const items = [
    item({ status: 'unchanged', images: undefined, a11y: a11y([], rule('native-target-size', ['Story > RCTView#close'])) }),
    item({
      key: 'k2',
      title: 'UI/Link',
      status: 'unchanged',
      images: undefined,
      a11y: a11y(['native-text-contrast'], rule('native-text-contrast', ['Story > RCTText "Saved"'])),
    }),
    item({ key: 'k3', title: 'UI/Card', status: 'unchanged', images: undefined, a11y: a11y([]) }),
  ];
  const report = { ...reportOf(items), a11yTotals: { stories: 2, violations: 2, new: 1 } };
  const r = render(report, [], rn);
  assert.equal(r.blocking, false);
  assert.equal(r.description, 'No visual changes');
  const body = r.bodies[0];
  assert.match(
    body,
    /✅ \*\*No visual changes\*\* across 3 screenshots on iOS · `abcdef1`\n\n♿ \*\*2\*\* accessibility issues in \*\*2\*\* screenshots \(1 new\) — listed below\n/,
  );
  assert.match(body, /### ♿ Accessibility <sub>\(won't block\)<\/sub>/);
  // The one with a new issue first, open; the old one closed.
  assert.ok(body.indexOf('UI/Link') < body.indexOf('UI/Button'));
  assert.match(body, /<details open>\n<summary><b>UI\/Link › Primary · <i>iOS · light<\/i><\/b> — 1 issue, 1 new<\/summary>/);
  assert.match(
    body,
    /- \*\*New\*\* · serious · \[Text must have a contrast ratio of at least 4\.5:1 &lt;WCAG&gt;\]\(https:\/\/www\.w3\.org\/WAI\/WCAG22\/Understanding\/contrast-minimum\.html\) \(`native-text-contrast`\)\n {2}- `Story > RCTText "Saved"`: Contrast 2\.84:1 ' 'x'\n/,
  );
  assert.match(body, /<details>\n<summary><b>UI\/Button › Primary · <i>iOS · light<\/i><\/b> — 1 issue<\/summary>\n\n- serious/);
  assert.doesNotMatch(body, /UI\/Card/, 'nothing found: not listed');
  // A rule with more elements than it lists counts them all.
  const all = Array.from({ length: 25 }, (_, i) => `button ${i + 1}`);
  const crowded = { ...rule('native-touchable-name', all.slice(0, 20)), allTargets: all };
  const long = render(reportOf([item({ status: 'unchanged', images: undefined, a11y: a11y([], crowded) })]), [], rn).bodies[0];
  assert.match(long, /<\/b> — 25 issues<\/summary>/);
  assert.match(long, /`button 5`: .*\n {2}- and 20 more\n/);
  // An app with many old issues does not fill the pull request with comments.
  const many = Array.from({ length: 500 }, (_, i) => ({ ...items[0]!, key: `k${i}` }));
  const { bodies } = render(reportOf([...many, items[1]!]), [], rn);
  assert.equal(bodies.length, 1);
  assert.equal((bodies[0].match(/<details/g) ?? []).length, 30);
  assert.match(bodies[0], /UI\/Link[^]*\n…and 471 more with issues\n/);
  const manyNew = Array.from({ length: 40 }, (_, i) => ({ ...items[1]!, key: `n${i}` }));
  assert.match(render(reportOf([...many, ...manyNew]), [], rn).bodies[0], /\n…and 510 more with issues, 10 of them with new ones\n/);
  // Without results (iOS, Android, or an app without the probe) there is no line at all.
  assert.doesNotMatch(render(reportOf([item({})])).bodies[0], /♿/);
});

test("renderComment: links only the help of storydiff's own accessibility rules", () => {
  // A fork's pull request brings its own report, and the comment is the action's.
  const bodyFor = (helpUrl: string) => {
    const nodes = [
      {
        target: ['t'],
        html: '',
        failureSummary: 'see [s](https://evil.example) www.evil.example \\[a\\] x@-evil.example e/x#1 e/x/pull/1',
      },
    ];
    const a11y = { violations: [{ id: 'r', impact: 'minor', help: 'h', helpUrl, nodes }], incomplete: [], newViolations: [], newNodes: 0 };
    return render(reportOf([item({ status: 'unchanged', images: undefined, a11y })]), [], FLAVORS['react-native']).bodies[0];
  };
  for (const { helpUrl } of Object.values(RULES)) assert.ok(bodyFor(helpUrl).includes(`[h](${helpUrl})`), helpUrl);
  for (const other of [
    'https://evil.example/https://www.w3.org/WAI/x',
    'https://www.w3.org.evil.example/WAI/',
    'https://www.w3.org@evil.example/WAI/',
    'https://www.w3.org/WAI/../2005/',
    'https://www.w3.org/WAI/%2E%2e/2005/',
    'https://www.w3.org/WAI/x/.%2e/../2005/',
  ]) {
    assert.match(
      bodyFor(other),
      /- minor · h \(`r`\)\n {2}- `t`: see &#91;s&#93;\(https&#58;\/\/evil\.example\) www&#46;evil\.example &#92;&#91;a&#92;&#93; x@\u2060-evil\.example e\/x#\u20601 e\/x\/pull\/\u20601\n/,
      other,
    );
  }
});
