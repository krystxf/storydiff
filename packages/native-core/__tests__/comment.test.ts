/* oxlint-disable typescript/no-unsafe-assignment, typescript/no-unsafe-type-assertion */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { RULES } from '../../cli/src/native-a11y/check.ts';
import {
  approvalCheck,
  approvalTargets,
  canApprove,
  looksBlocks,
  nextLooks,
  readLooks,
  markers,
  norm,
  paginate,
  parseApprovals,
  renderComment,
  reportComments,
  type GhComment,
} from '../scripts/comment.ts';
import type { CaptureError, Report, ReportItem } from '../scripts/lib.ts';
import { FLAVORS } from '../scripts/platforms.ts';
import { runScript, tempDir, writeScenario } from './helpers.ts';
import { HOSTILE_COMMENTS, inFiveSeconds } from './hostile-comments.ts';

const ios = FLAVORS.ios;
const m = markers(ios);
const comment = (body: string, extra: Partial<GhComment> = {}): GhComment => ({
  id: 1,
  body,
  html_url: '',
  updated_at: '2026-06-01T12:00:00Z',
  user: { type: 'User', login: 'dev' },
  ...extra,
});

test('norm: › and > and case and spacing all match', () => {
  assert.equal(norm('UI/Button › Default'), norm('ui/button>default'));
  assert.equal(norm('  UI/Button   >  Default '), 'ui/button›default');
});

test('markers: per flavor', () => {
  assert.equal(m.marker, '<!-- storydiff-ios-bot -->');
  assert.equal(markers(FLAVORS['react-native']).partMarker(2), '<!-- storydiff-rn-bot part=2 -->');
  assert.ok(markers(FLAVORS.android).partRe.test('<!-- storydiff-android-bot part=3 -->\nrest'));
  assert.equal(m.partMarker(1), m.marker);
});

test("reportComments: the token's own marked comments, part 1 first", () => {
  const own = { type: 'Bot', login: 'github-actions[bot]' };
  const found = reportComments(
    [
      comment(`${m.partMarker(2)}\nsecond`, { id: 2, user: own }),
      comment(`${m.marker}\nfirst`, { id: 1, user: own }),
      comment(`${m.marker}\nspoofed`, { id: 3 }),
      comment(`${m.partMarker(99)}\nspoofed`, { id: 4 }),
      comment(`${markers(FLAVORS.android).marker}\nandroid's`, { id: 5, user: own }),
      comment('approve changes UI/Button', { id: 6, user: own }),
    ],
    m,
    'GitHub-Actions[bot]',
  );
  assert.deepEqual(
    found.map((c) => c.id),
    [1, 2],
  );
});

test('parseApprovals: the lines of people, not of bots or reports', () => {
  const approvals = parseApprovals([
    comment('approve changes UI/Button\nApprove change UI/Card › Default  \r\n  nothing here'),
    comment('approve changes UI/Other', { user: { type: 'User', login: 'outsider' } }),
    comment('approve changes UI/Bot', { user: { type: 'Bot', login: 'x' } }),
    comment('approve changes UI/Bot2', { user: { type: 'User', login: 'renovate[bot]' } }),
    comment('approve changes UI/Ghost', { user: undefined }),
    comment(`${m.marker}\napprove changes UI/Self`),
    comment(`${m.partMarker(2)}\napprove changes UI/SelfPart`),
    comment('To approve:\n```\napprove changes UI/Fenced\n```\napprove changes UI/AfterFence'),
    comment('please approve changes UI/Inline'),
  ]);
  const at = Date.parse('2026-06-01T12:00:00Z');
  assert.deepEqual(approvals, [
    { login: 'dev', target: 'ui/button', at },
    { login: 'dev', target: 'ui/card›default', at },
    { login: 'outsider', target: 'ui/other', at },
    { login: 'dev', target: 'ui/afterfence', at },
  ]);
});

test('approvalTargets: only lines GitHub shows as text', () => {
  const body = [
    'approve changes UI/A',
    '   approve changes UI/Indented3',
    '    approve changes UI/IndentedCode',
    '> approve changes UI/Quoted',
    '~~~',
    'approve changes UI/InTildes',
    '```', // not the closing fence: tildes opened it
    'approve changes UI/StillInTildes',
    '~~~~',
    '````md',
    'approve changes UI/InLongFence',
    '```',
    'approve changes UI/StillInLongFence',
    '````',
    'approve changes UI/B <!-- a note -->',
    '<!--',
    'approve changes UI/InComment',
    '-->',
    'text <!-- approve changes UI/InlineComment --> more',
    '<!-- hidden',
    'approve changes UI/InCommentToo --> approve changes UI/NotAtStart',
    'approve  changes UI/TwoSpaces', // no workflow run starts for these two
    'approve\tchanges UI/Tab',
    'approve changes UI/C',
    'approve changes   ',
  ].join('\n');
  assert.deepEqual(approvalTargets(body), ['ui/a', 'ui/indented3', 'ui/b', 'ui/c']);
});

test("parseApprovals: no action's report is an approval, whoever wrote it", () => {
  // With a user's token (PAT), every report comment is a person's: each action must skip them all.
  const reports = [
    '<!-- storydiff-bot -->',
    '<!-- storydiff-bot part=2 -->',
    '<!-- storydiff-ios-bot -->',
    '<!-- storydiff-android-bot part=3 -->',
    '<!-- storydiff-rn-bot -->',
    '<!-- visual-regression-bot -->',
  ].map((marker) => comment(`${marker}\n## Storydiff\n\napprove changes UI/Button`, { user: { type: 'User', login: 'pat-owner' } }));
  assert.deepEqual(parseApprovals(reports), []);
});

test('approvalTargets: a note after two spaces or a tab is not part of the name', () => {
  const body = [
    'approve changes UI/Button            # every variant of the component',
    'approve changes UI/Card › Default\t# one story',
    'approve changes Pages/Issue #12',
    'approve changes Pages/Issue #13  # and a note',
    'approve changes UI/Tag #1 # one space: part of the name',
    'approve changes   # nothing but a note',
    'approve changes UI/Last  # a note\r', // half of a Windows line end
  ].join('\n');
  assert.deepEqual(approvalTargets(body), [
    'ui/button',
    'ui/card›default',
    'pages/issue #12',
    'pages/issue #13',
    'ui/tag #1 # one space: part of the name',
    'ui/last',
  ]);
});

for (const [name, body] of Object.entries(HOSTILE_COMMENTS)) {
  test(`a comment of any shape is read in linear time: ${name}`, () => {
    const comments = [comment(body), comment(`${m.marker}\n${body}`)];
    inFiveSeconds(() => [parseApprovals(comments), readLooks(reportComments(comments, m, 'dev'))]);
  });
}

test('canApprove: write access or more (maintain counts as write; triage as read)', () => {
  assert.deepEqual(['admin', 'write', 'read', 'none', '', undefined].map(canApprove), [true, true, false, false, false, false]);
});

test('paginate: blocks are never split; parts carry markers and navigation', () => {
  const opts = { m, heading: ios.heading, limit: 100 };
  assert.deepEqual(paginate({ head: 'H', blocks: ['a', 'b'], footer: 'F' }, opts), ['HabF']);
  const parts = paginate({ head: 'HEAD\n', blocks: ['x'.repeat(40), 'y'.repeat(40), 'z'.repeat(40)], footer: '\nFOOT' }, opts);
  assert.equal(parts.length, 2);
  assert.ok(parts[0].startsWith('HEAD\n' + 'x'.repeat(40) + 'y'.repeat(40)));
  assert.ok(parts[0].endsWith('<sub>Continued in the next comment (part 2/2).</sub>\n'));
  assert.ok(parts[1]?.startsWith(`${m.partMarker(2)}\n${ios.heading} · part 2/2\n\n${'z'.repeat(40)}\nFOOT`));
});

const item = (over: Partial<ReportItem>): ReportItem => ({
  id: 'ui-button--primary',
  title: 'UI/Button',
  name: 'Primary',
  platform: 'ios',
  theme: 'light',
  key: 'ios__ui-button--primary__light',
  status: 'changed',
  images: { before: 'b.png', after: 'a.png', diff: 'd.png' },
  ...over,
});
const reportOf = (items: ReportItem[]): Report => {
  const totals = { changed: 0, added: 0, removed: 0, unchanged: 0 };
  for (const i of items) totals[i.status]++;
  return { totals, items, minPixels: 20, threshold: 0.03 };
};
/** Approved by name, whatever the stories look like. */
const byName = (approved: string[]) => {
  const named = new Set(approved.map(norm));
  return (i: ReportItem) => named.has(norm(i.title)) || named.has(norm(`${i.title} › ${i.name}`));
};
const render = (report: Report, approved: string[] = [], flavor = ios) =>
  renderComment(report, flavor, { isApproved: byName(approved), headSha: 'abcdef1234', imgUrl: (f) => `https://x/${f}` });

test('renderComment: changes block until approved, per component or per story', () => {
  const report = reportOf([
    item({}),
    item({ theme: 'dark', key: 'k2' }),
    item({ id: 'card', title: 'UI/Card', name: 'Default', key: 'k3' }),
  ]);
  let r = render(report);
  assert.equal(r.blocking, true);
  assert.equal(r.description, '3 visual change(s) need approval');
  assert.match(r.bodies[0], /⛔ \*\*3 visual changes need approval\*\*/);
  assert.match(r.bodies[0], /```\napprove changes UI\/Button\napprove changes UI\/Card\n```/);
  assert.match(r.bodies[0], /<img src="https:\/\/x\/b.png" width="240" alt="">/);
  assert.match(r.bodies[0], /`abcdef1`\n\n\*\*iOS:\*\* 3 changed\n/);

  r = render(report, ['UI/Button']);
  assert.equal(r.description, '1 visual change(s) need approval');
  assert.match(r.bodies[0], /### ✅ Changed — approved/);

  r = render(report, ['ui/button', 'UI/Card > Default']);
  assert.equal(r.blocking, false);
  assert.equal(r.description, 'All 3 visual change(s) approved');
});

test('renderComment: added and removed never block; empty and unchanged reports', () => {
  let r = render(
    reportOf([item({ status: 'added', images: { after: 'a.png' } }), item({ status: 'removed', images: { before: 'b.png' } })]),
  );
  assert.equal(r.blocking, false);
  assert.equal(r.description, 'No changes needing approval');
  assert.match(r.bodies[0], /width="300"/);

  r = render(reportOf([item({ status: 'unchanged', images: undefined })]));
  assert.match(r.bodies[0], /✅ \*\*No visual changes\*\* across 1 screenshots on iOS · `abcdef1`/);
  assert.equal(r.description, 'No visual changes');

  for (const flavor of Object.values(FLAVORS)) {
    r = render(reportOf([]), [], flavor);
    assert.match(r.bodies[0], /✅ \*\*No stories to compare:\*\*/, flavor.name);
    assert.ok(r.bodies[0].startsWith(`<!-- ${flavor.id}-bot -->\n${flavor.heading}\n\n`));
  }
});

test('renderComment: a failed capture blocks, whatever is approved', () => {
  const error = (over: Partial<CaptureError> = {}): CaptureError => ({
    key: 'ios__ui-chart--default__light',
    id: 'ui-chart--default',
    title: 'UI/Chart',
    name: 'Default',
    platform: 'ios',
    theme: 'light',
    side: 'head',
    error: 'story did not render',
    ...over,
  });
  // Nothing else to say: not "no visual changes", which it cannot know.
  let r = render({ ...reportOf([item({ status: 'unchanged', images: undefined })]), errors: [error()] });
  assert.equal(r.blocking, true);
  assert.equal(r.description, '1 screenshot(s) could not be taken');
  assert.match(r.bodies[0], /⚠️ \*\*1\*\* not captured · 1 unchanged · `abcdef1`\n\n\*\*iOS:\*\* 1 not captured\n/);
  assert.match(r.bodies[0], /⛔ \*\*1 screenshot could not be taken\*\*/);
  assert.doesNotMatch(r.bodies[0], /ignore-story-names/);
  assert.match(
    r.bodies[0],
    /### ⚠️ Not captured\n\n- <b>UI\/Chart › Default · <i>iOS · light<\/i><\/b>, on this PR: story did not render\n/,
  );
  assert.doesNotMatch(r.bodies[0], /No visual changes|No stories to compare/);

  // Not even when no story could be captured.
  r = render(
    { ...reportOf([]), errors: [error({ side: 'both' }), error({ side: 'base', platform: 'android' })] },
    [],
    FLAVORS['react-native'],
  );
  assert.equal(r.description, '2 screenshot(s) could not be taken');
  assert.match(r.bodies[0], /\*\*iOS:\*\* 1 not captured · \*\*Android:\*\* 1 not captured/);
  assert.match(r.bodies[0], /, on this PR and its base: /);
  assert.match(r.bodies[0], /, on the base: /);
  assert.match(r.bodies[0], /If a story always fails on the base, fix it there first, or skip it with `ignore-story-names`\./);
  assert.doesNotMatch(r.bodies[0], /No stories to compare/);

  // An approval covers changes, not a capture that failed.
  const changed = { ...reportOf([item({})]), errors: [error()] };
  assert.equal(render(changed).description, '1 screenshot(s) could not be taken, 1 visual change(s) need approval');
  r = render(changed, ['UI/Button', 'UI/Chart']);
  assert.equal(r.blocking, true);
  assert.equal(r.description, '1 screenshot(s) could not be taken');

  // What failed is text from the pull request's own run: one line, no markup, no mentions.
  r = render({ ...reportOf([]), errors: [error({ title: '<img src=x>', error: `@org/team <b>\nsecond line` })] });
  assert.match(r.bodies[0], /&lt;img src=x&gt; › Default/);
  assert.match(r.bodies[0], /: @\u2060org\/team &lt;b&gt;\n/);
  assert.doesNotMatch(r.bodies[0], /second line/);

  // A reason is cut after 300 characters.
  r = render({ ...reportOf([]), errors: [error({ error: 'x'.repeat(301) })] });
  assert.match(r.bodies[0], /: x{300}\n/);
});

test('renderComment: the footer names the platforms in the report', () => {
  const rn = FLAVORS['react-native'];
  const both = render(reportOf([item({}), item({ platform: 'android', key: 'a' })]), [], rn);
  assert.match(both.bodies[0], /Storydiff · iOS and Android screenshots, each compared against its own base-branch capture/);
  assert.match(both.bodies[0], /\*\*iOS:\*\* 1 changed · \*\*Android:\*\* 1 changed/);
  assert.match(both.bodies[0], /width="200"/);
  const androidOnly = render(reportOf([item({ platform: 'android' })]), [], rn);
  assert.match(androidOnly.bodies[0], /Storydiff · Android screenshots, each compared/);
  assert.match(render(reportOf([]), [], FLAVORS.android).bodies[0], /Storydiff · Android emulator screenshots of this PR/);
});

test('renderComment: a long report continues in more comments', () => {
  const items = Array.from({ length: 400 }, (_, i) => item({ id: `s${i}`, name: `Story ${i}`, key: `k${i}` }));
  const r = render(reportOf(items));
  assert.ok(r.bodies.length > 1);
  assert.ok(r.bodies.every((b) => b.length <= 65536));
  assert.ok(r.bodies[1]?.startsWith(m.partMarker(2)));
  assert.equal((r.bodies[0].match(/<details open>/g) ?? []).length, 8); // MAX_OPEN
});

test('evaluate.ts: DRY_RUN prints the comment and the status, APPROVALS approves', () => {
  for (const [flavor, platforms] of [
    ['ios', ['ios']],
    ['android', ['android']],
    ['react-native', ['ios', 'android']],
  ] as const) {
    const dir = tempDir();
    writeScenario(path.join(dir, 'captures'), platforms);
    const id = FLAVORS[flavor].id;
    assert.equal(runScript('diff.ts', ['--captures', 'captures', '--out', `.${id}/out`], { STORYDIFF_FLAVOR: flavor }, dir).code, 0);
    const env = {
      STORYDIFF_FLAVOR: flavor,
      DRY_RUN: '1',
      GITHUB_TOKEN: 'x',
      GITHUB_REPOSITORY: 'o/r',
      PR_NUMBER: '1',
      HEAD_SHA: '0123456789',
    };

    const blocked = runScript('evaluate.ts', [], env, dir);
    assert.equal(blocked.code, 0, blocked.stderr);
    assert.ok(blocked.stdout.startsWith(`<!-- ${id}-bot -->\n${FLAVORS[flavor].heading}\n`));
    const notTaken = `${2 * platforms.length} screenshot\\(s\\) could not be taken`;
    assert.match(blocked.stdout, new RegExp(`status=failure · ${notTaken}, ${4 * platforms.length} visual change\\(s\\) need approval`));
    assert.match(blocked.stdout, /<img src="ios__|<img src="android__/); // dry runs show file names

    // The file a story comes from changes nothing here.
    const file = path.join(dir, `.${id}`, 'out', 'report.json');
    const report: Report = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const other of [undefined, null, 'src/A.stories.tsx']) {
      fs.writeFileSync(file, JSON.stringify({ ...report, items: report.items.map((i) => ({ ...i, file: other })) }));
      assert.equal(runScript('evaluate.ts', [], env, dir).stdout, blocked.stdout);
    }

    // Approving the changes is not enough while a story could not be captured.
    const approvals = { ...env, APPROVALS: 'UI/Button,ui/card › default' };
    assert.match(runScript('evaluate.ts', [], approvals, dir).stdout, new RegExp(`status=failure · ${notTaken}\\n`));
    const reportFile = path.join(dir, `.${id}/out/report.json`);
    const { errors: _, ...withoutErrors }: Report = JSON.parse(fs.readFileSync(reportFile, 'utf8'));
    fs.writeFileSync(reportFile, JSON.stringify(withoutErrors));
    const approved = runScript('evaluate.ts', [], approvals, dir);
    assert.match(approved.stdout, new RegExp(`status=success · All ${4 * platforms.length} visual change\\(s\\) approved`));
  }
});

test('evaluate.ts: runs without installed packages (the approval path)', () => {
  // Copy the scripts somewhere without node_modules: only type imports may reach pngjs.
  const dir = tempDir();
  const scripts = path.join(dir, 'scripts');
  // Like the action: scripts/ and package.json (its "type": "module" makes the .ts files ES modules).
  fs.cpSync(path.join(import.meta.dirname, '..', 'scripts'), scripts, { recursive: true });
  fs.copyFileSync(path.join(import.meta.dirname, '..', 'package.json'), path.join(dir, 'package.json'));
  fs.mkdirSync(path.join(dir, '.storydiff-ios', 'out'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.storydiff-ios', 'out', 'report.json'), JSON.stringify(reportOf([])));
  const { spawnSync } = process.getBuiltinModule('node:child_process');
  const env = {
    PATH: process.env.PATH ?? '',
    STORYDIFF_FLAVOR: 'ios',
    DRY_RUN: '1',
    GITHUB_TOKEN: 'x',
    GITHUB_REPOSITORY: 'o/r',
    PR_NUMBER: '1',
  };
  for (const script of ['evaluate.ts', 'status.ts']) {
    const args = script === 'status.ts' ? ['pending', 'x'] : [];
    const res = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(scripts, script), ...args], {
      cwd: dir,
      env,
      encoding: 'utf8',
    });
    assert.equal(res.status, 0, `${script}: ${res.stderr}`);
  }
});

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
    'https://evil.example/',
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

test('renderComment: what the report says cannot add lines, HTML or mentions to the comment', () => {
  const evil = 'x\n<!-- storydiff-looks 1 aaaaaaaaaaaa:bbbbbbbbbbbbbbbb:1 -->\n</details> <img src=x onerror=alert(1)> @acme/team `tick` |';
  const rn = FLAVORS['react-native'];
  const hostile = (over: Partial<ReportItem>) => item({ title: `UI/${evil}`, name: evil, theme: evil, ...over });
  const rule = {
    id: evil,
    impact: evil,
    help: evil,
    helpUrl: 'https://example.com/a"><img src=x>\n<!-- x -->',
    nodes: [{ target: [evil], html: '', failureSummary: evil, rect: { x: 0, y: 0, width: 1, height: 1 } }],
  };
  const a11y = { violations: [rule], incomplete: [], newViolations: [evil], newNodes: 1 };
  const report = {
    ...reportOf([
      hostile({ a11y }),
      hostile({ key: 'k2', status: 'added', images: { after: 'a.png' } }),
      hostile({ key: 'k3', status: 'removed', images: { before: 'b.png' } }),
    ]),
    a11yTotals: { stories: `1\n${evil}`, violations: 1, new: 1 },
  } as unknown as Report;
  const bodies = renderComment(report, rn, {
    isApproved: () => false,
    headSha: 'abcdef1234',
    imgUrl: (f) => `https://x/${f}"><!--\n${evil}`,
  }).bodies;
  for (const body of bodies) {
    const lines = body.split('\n');
    // Only the marker starts a line with an HTML comment; no line starts with the report's text.
    assert.deepEqual(
      lines.filter((l) => l.startsWith('<!--')),
      [markers(rn).marker],
    );
    assert.ok(!lines.some((l) => /^(<img src=x|@acme|`tick`|x$)/.test(l)));
    // Outside the approval lines (a fence and code spans: shown as written), everything is
    // escaped, no one is mentioned, and images and links keep their quotes.
    const text = body
      .replace(/^```\n[^]*?\n```$/m, '')
      .replace(/^Approve this story: (`+)approve changes .*\1$/gm, '')
      .replace(/`[^`\n]*`/g, '');
    assert.ok(!text.includes('<img src=x') && !text.includes('"><'));
    assert.doesNotMatch(text.replace(/="[^"]*"/g, ''), /@acme/);
    // A table row keeps its three cells.
    for (const row of lines.filter((l) => l.startsWith('| <img'))) assert.equal(row.split('|').length, 5, row);
    assert.match(body, /<summary><b>UI\/x &lt;!-- storydiff-looks/);
    assert.match(body, /&lt;\/details&gt; &lt;img src=x onerror=alert\(1\)&gt; @\u2060acme\/team 'tick' '/);
  }
  // The approval line shows the title as written, to copy, backticks and all.
  assert.ok(bodies[0].includes('approve changes UI/x <!-- storydiff-looks 1'), 'in the fence, as written, on one line');
  const tick = renderComment(reportOf([item({ title: 'UI/`Code`', name: 'A' })]), ios, { isApproved: () => false, imgUrl: (f) => f });
  assert.ok(tick.bodies[0].includes('Approve this story: ``approve changes UI/`Code` › A``'));
});

test('renderComment: thousands of components still fit, and say how many more there are', () => {
  const items = Array.from({ length: 2500 }, (_, i) =>
    item({ id: `c${i}`, title: `Components/Very/Long/Path/Component${i}`, key: `k${i}` }),
  );
  const r = render(reportOf(items));
  assert.ok(r.bodies.every((b) => b.length <= 65536));
  const first = r.bodies[0];
  assert.equal((first.match(/^approve changes Components/gm) ?? []).length, 50);
  assert.match(first, /…and 2450 more components: each story below has its approval line\./);
  // Every story keeps its own approval line, in some part.
  assert.equal((r.bodies.join('\n').match(/Approve this story: `approve changes/g) ?? []).length, 2500);
});

test('paginate: a block too long for any comment is left out with a note', () => {
  const parts = paginate({ head: 'H\n', blocks: ['a', 'x'.repeat(500), 'b'], footer: 'F' }, { m, heading: ios.heading, limit: 100 });
  assert.ok(parts.every((p) => p.length < 300));
  assert.match(parts.join(''), /A story's section is too long for a GitHub comment \(500 characters\) and is left out/);
  assert.match(parts.at(-1)!, /bF$/);
});

test('looks: the record round-trips, keeps the time of a look it knows, and starts a new one over', () => {
  const at = (iso: string) => Date.parse(iso);
  const own = (body: string, updated = '2026-06-01T12:00:00Z'): GhComment => comment(`${m.marker}\n${body}`, { updated_at: updated });
  const a = item({ look: 'aaaaaaaaaaaaaaaa' });
  const card = item({ title: 'UI/Card', name: 'Default', key: 'k2', look: 'cccccccccccccccc' });
  // The first report: no record, so nothing is known yet.
  let looks = nextLooks(readLooks([]), [a, card, item({ key: 'k3', status: 'added' }), item({ key: 'k4', look: 'not a look' })]);
  assert.deepEqual(
    [...looks.values()],
    [
      { look: 'aaaaaaaaaaaaaaaa', since: undefined },
      { look: 'cccccccccccccccc', since: undefined },
    ],
  );
  // Written to a comment at 12:00:00: a new look's time is when that comment was written.
  const written = own(looksBlocks(looks).join(''));
  looks = readLooks([written]);
  assert.deepEqual(
    [...looks.values()].map((l) => l.since),
    [at('2026-06-01T12:00:00Z'), at('2026-06-01T12:00:00Z')],
  );
  // Written again later: the times stay, whatever the comment's own time.
  const again = own(looksBlocks(nextLooks(looks, [a, card])).join(''), '2026-06-02T08:00:00Z');
  looks = readLooks([again]);
  assert.deepEqual(
    [...looks.values()].map((l) => l.since),
    [at('2026-06-01T12:00:00Z'), at('2026-06-01T12:00:00Z')],
  );
  // The button changes: its time starts over; the card keeps its own.
  const b = { ...a, look: 'bbbbbbbbbbbbbbbb' };
  const next = nextLooks(looks, [b, card]);
  assert.deepEqual(
    [...next.values()].map((l) => l.since),
    [undefined, at('2026-06-01T12:00:00Z')],
  );

  // Approvals: only after the look's time, by a story's component or its own name.
  const approval = (target: string, iso: string) => ({ login: 'dev', target: norm(target), at: at(iso) });
  const check = approvalCheck(
    [approval('UI/Button', '2026-06-01T12:00:00Z'), approval('UI/Card › Default', '2026-06-01T12:00:01Z')],
    looks,
  );
  assert.equal(check.isApproved(a), false, 'written in the same second as the comment: not after it');
  assert.equal(check.wasApproved!(a), true);
  assert.equal(check.isApproved(card), true);
  const edited = [approval('UI/Button', '2026-06-01T12:00:01Z'), approval('UI/Button', '2026-05-31T12:00:00Z')];
  assert.equal(approvalCheck(edited, looks).isApproved(a), true, 'an earlier comment, edited after a later one was written');
  assert.equal(approvalCheck([approval('UI/Button', '2026-06-01T12:00:01Z')], next).isApproved(b), false, 'a new look');
});

test('looks: only whole record lines count; a story recorded twice keeps its later time; lines stay short', () => {
  const story = (n: number) => item({ key: `k${n}`, look: 'aaaaaaaaaaaaaaaa' });
  const lines = looksBlocks(nextLooks(new Map(), [story(1)]));
  const [, entry = ''] = lines[0]?.match(/ ([0-9a-f]{12}:[0-9a-f]{16}):- /) ?? [];
  const read = (body: string) => readLooks([comment(body, { updated_at: '2026-06-01T12:00:00Z' })]);
  assert.equal(read(`x <!-- storydiff-looks 1 ${entry}:1 -->`).size, 0, 'not at the start of a line');
  assert.equal(read(`<!-- storydiff-looks 1 ${entry}:1 --> x`).size, 0, 'not the whole line');
  assert.equal(read(`<!-- storydiff-looks 1 ${entry}:1 zz:1 -->`).size, 1, 'a malformed entry is skipped');
  const twice = (a: string, b: string) => [...read(`<!-- storydiff-looks 1 ${a} -->\n<!-- storydiff-looks 1 ${b} -->`).values()];
  const look = 'aaaaaaaaaaaaaaaa';
  assert.deepEqual(twice(`${entry}:1`, `${entry}:2`), [{ look, since: 2000 }], 'twice: the later time');
  assert.deepEqual(twice(`${entry}:2`, `${entry}:1`), [{ look, since: 2000 }], 'in either order');
  const other = entry.replace(look, 'bbbbbbbbbbbbbbbb');
  assert.deepEqual(twice(`${entry}:1`, `${other}:2`), [], 'twice with two looks: dropped');
  assert.deepEqual(twice(`${entry}:1 ${other}:2`, `${entry}:3`), [], 'also when the first look comes back');
  const record = (n: number) =>
    looksBlocks(
      nextLooks(
        new Map(),
        Array.from({ length: n }, (_, k) => story(k)),
      ),
    );
  assert.equal(record(1600).length, 1, 'in one line, a write that fails between two comments cannot lose a half');
  const many = record(2000);
  assert.ok(many.length > 1 && many.every((l) => l.length <= 60000 + 40));
  assert.equal(readLooks([comment(many.join(''), { updated_at: '2026-06-01T12:00:00Z' })]).size, 2000);
});
