/* oxlint-disable typescript/no-unsafe-assignment, typescript/no-unsafe-return, typescript/no-unsafe-type-assertion */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import * as Schema from 'effect/Schema';

import { manifestEntrySchema, type ManifestEntry, type Report } from '../scripts/lib.ts';
import { FLAVORS, type FlavorName } from '../scripts/platforms.ts';
import { png, runScript, tempDir, writeCapture, writeScenario, type Rgba } from './helpers.ts';

const parseManifest = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Array(manifestEntrySchema)));
/** Write the manifest again, with what `edit` makes of each entry. */
const editManifest = (file: string, edit: (m: ManifestEntry) => ManifestEntry): void =>
  fs.writeFileSync(file, JSON.stringify(parseManifest(fs.readFileSync(file, 'utf8')).map(edit)));

for (const name of Object.keys(FLAVORS) as FlavorName[]) {
  const flavor = FLAVORS[name];
  test(`diff.ts (${name}): every outcome, per platform`, () => {
    const dir = tempDir();
    writeScenario(path.join(dir, 'captures'), flavor.platforms);
    const res = runScript('diff.ts', ['--captures', 'captures', '--out', 'out'], { STORYDIFF_FLAVOR: name }, dir);
    assert.equal(res.code, 0, res.stderr);
    const report = JSON.parse(fs.readFileSync(path.join(dir, 'out', 'report.json'), 'utf8')) as Report;
    const n = flavor.platforms.length;
    // Per platform and theme: Primary and Card changed; Ghost and Tiny unchanged; New added;
    // Old removed; Broken (failed in head) is an error, never "removed", which would not block.
    assert.deepEqual(report.totals, { changed: 4 * n, added: 2 * n, removed: 2 * n, unchanged: 4 * n });
    assert.deepEqual(
      report.errors,
      flavor.platforms.flatMap((platform) =>
        ['dark', 'light'].map((theme) => ({
          key: `${platform}__broken--story__${theme}`,
          id: 'broken--story',
          title: 'UI/Broken',
          name: 'Story',
          platform,
          theme,
          side: 'head',
          error: 'story did not render',
        })),
      ),
    );
    assert.equal(report.minPixels, 20);
    assert.equal(report.threshold, 0.03);

    for (const platform of flavor.platforms) {
      const item = (id: string, theme = 'light') => report.items.find((i) => i.platform === platform && i.id === id && i.theme === theme);
      const primary = item('button--primary');
      assert.ok(primary);
      assert.equal(primary.status, 'changed');
      assert.equal(primary.diffPixels, 100);
      assert.equal(primary.sizeChanged, false);
      assert.equal(primary.key, `${platform}__button--primary__light`);
      assert.deepEqual(primary.images, {
        before: `${platform}__button--primary__light.before.png`,
        after: `${platform}__button--primary__light.after.png`,
        diff: `${platform}__button--primary__light.diff.png`,
      });
      for (const f of Object.values(primary.images)) assert.ok(fs.existsSync(path.join(dir, 'out', f)), f);
      // What the change looks like, for approvals: the story key and the head screenshot's bytes.
      const head = fs.readFileSync(path.join(dir, 'out', primary.images.after));
      assert.equal(primary.look, createHash('sha256').update(primary.key).update('\0').update(head).digest('hex').slice(0, 16));
      assert.notEqual(item('button--primary', 'dark')?.look, primary.look, 'another theme, another look');
      assert.equal(item('chip--tiny')?.look, undefined, 'only changed stories have one');

      const card = item('card--default', 'dark');
      assert.ok(card);
      assert.equal(card.status, 'changed');
      assert.equal(card.sizeChanged, true);
      // The base is padded with transparent pixels to the head's 40×36: the new 40×6 strip differs.
      assert.equal(card.diffPixels, 240);

      assert.equal(item('chip--tiny')?.status, 'unchanged');
      assert.equal(item('chip--tiny')?.diffPixels, 4);
      assert.equal(item('badge--new')?.status, 'added');
      assert.deepEqual(item('badge--new')?.images, { after: `${platform}__badge--new__light.after.png` });
      assert.equal(item('badge--old')?.status, 'removed');
      assert.equal(item('broken--story'), undefined);
    }
    assert.match(res.stdout, new RegExp(`${flavor.platforms[0]} diff totals: `));
  });
}

test('diff.ts: stories whose ids differ only in non-ASCII letters keep their own key and images', () => {
  const dir = tempDir();
  const [red, green, blue]: [Rgba, Rgba, Rgba] = [
    [255, 0, 0, 255],
    [0, 255, 0, 255],
    [0, 0, 255, 255],
  ];
  const shots = (button: Rgba, card: Rgba) => [
    { id: 'ボタン--primary', title: 'ボタン', name: 'Primary', theme: 'light', png: png(20, 20, button) },
    { id: 'カード--primary', title: 'カード', name: 'Primary', theme: 'light', png: png(20, 20, card) },
  ];
  writeCapture(path.join(dir, 'captures/ios/base'), 'ios', shots(red, green));
  writeCapture(path.join(dir, 'captures/ios/head'), 'ios', shots(green, blue));
  const res = runScript('diff.ts', ['--captures', 'captures', '--out', 'out'], { STORYDIFF_FLAVOR: 'react-native' }, dir);
  assert.equal(res.code, 0, res.stderr);
  const report: Report = JSON.parse(fs.readFileSync(path.join(dir, 'out', 'report.json'), 'utf8'));
  assert.equal(report.totals.changed, 2);
  assert.equal(new Set(report.items.map((i) => i.key)).size, 2, 'a key each');
  for (const [id, color] of [
    ['ボタン--primary', green],
    ['カード--primary', blue],
  ] as const) {
    const after = report.items.find((i) => i.id === id)?.images?.after ?? '';
    assert.deepEqual(fs.readFileSync(path.join(dir, 'out', after)), png(20, 20, color), `${id} shows its own screenshot`);
  }
});

test('diff.ts: a React Native story has its file, the one of the base when the base has the story', () => {
  const dir = tempDir();
  const shot = (id: string, storyFile?: string, image?: Buffer) => ({
    id,
    title: id,
    name: 'Story',
    theme: 'light',
    storyFile,
    png: image,
  });
  const image = png(20, 20, [0, 0, 255, 255]);
  writeCapture(path.join(dir, 'captures/ios/base'), 'ios', [
    shot('both', 'pay/A.tsx', image),
    shot('removed', 'pay/B.tsx', image),
    shot('unnamed', undefined, image),
    shot('failed', 'pay/C.tsx', image),
  ]);
  writeCapture(path.join(dir, 'captures/ios/head'), 'ios', [
    shot('both', 'mine/A.tsx', image),
    shot('added', 'mine/D.tsx', image),
    shot('unnamed', 'mine/E.tsx', image),
    shot('failed', 'pay/C.tsx'),
  ]);
  const report = (flavor: FlavorName): Report => {
    const res = runScript('diff.ts', ['--captures', 'captures', '--out', 'out'], { STORYDIFF_FLAVOR: flavor }, dir);
    assert.equal(res.code, 0, res.stderr);
    return JSON.parse(fs.readFileSync(path.join(dir, 'out', 'report.json'), 'utf8'));
  };
  const { items, errors } = report('react-native');
  assert.deepEqual(Object.fromEntries(items.map((i) => [i.id, i.file])), {
    added: 'mine/D.tsx',
    both: 'pay/A.tsx',
    removed: 'pay/B.tsx',
    unnamed: null, // not known, which iOS and Android stories do not even say
  });
  assert.ok(errors?.length === 1 && errors.every((e) => !('file' in e)));
  // The app's own test writes the manifest there: nobody looked the file up.
  assert.ok(report('ios').items.every((i) => !('file' in i)));
});

test('diff.ts: a failed capture is an error on whichever side, and a report without one has no errors', () => {
  const dir = tempDir();
  const shot = (id: string, error?: string) => ({
    id,
    title: id,
    name: 'Story',
    theme: 'light',
    ...(error === undefined ? { png: png(4, 4, [0, 0, 0, 255]) } : { error }),
  });
  const run = (out: string): Report => {
    const res = runScript('diff.ts', ['--captures', 'captures', '--out', out], { STORYDIFF_FLAVOR: 'ios' }, dir);
    assert.equal(res.code, 0, res.stderr);
    return JSON.parse(fs.readFileSync(path.join(dir, out, 'report.json'), 'utf8'));
  };
  const side = (name: string) => path.join(dir, 'captures/ios', name);
  writeCapture(side('base'), 'ios', [shot('base', 'crashed'), shot('both', 'crashed'), shot('fine')]);
  writeCapture(side('head'), 'ios', [shot('base'), shot('both', ''), shot('fine'), shot('new', 'timed out')]);
  const report = run('out');
  assert.deepEqual(report.totals, { changed: 0, added: 0, removed: 0, unchanged: 1 });
  assert.deepEqual(
    report.errors?.map((e) => [e.id, e.side, e.error]),
    [
      ['base', 'base', 'crashed'],
      ['both', 'both', 'not captured'],
      ['new', 'head', 'timed out'],
    ],
  );

  writeCapture(side('base'), 'ios', [shot('fine')]);
  writeCapture(side('head'), 'ios', [shot('fine')]);
  assert.ok(!('errors' in run('clean')));
});

test('diff.ts: tells near colors apart at the default threshold as pixelmatch 8 does', () => {
  const dir = tempDir();
  const shots = (white: Rgba, yellow: Rgba) => [
    { id: 'white', title: 'Box', name: 'White', theme: 'light', png: png(20, 20, white) },
    { id: 'yellow', title: 'Box', name: 'Yellow', theme: 'light', png: png(20, 20, yellow) },
  ];
  writeCapture(path.join(dir, 'captures/ios/base'), 'ios', shots([255, 255, 255, 255], [255, 204, 0, 255]));
  writeCapture(path.join(dir, 'captures/ios/head'), 'ios', shots([229, 229, 229, 255], [255, 204, 51, 255]));
  const res = runScript('diff.ts', ['--captures', 'captures', '--out', 'out'], { STORYDIFF_FLAVOR: 'ios' }, dir);
  assert.equal(res.code, 0, res.stderr);
  const report: Report = JSON.parse(fs.readFileSync(path.join(dir, 'out', 'report.json'), 'utf8'));
  assert.deepEqual(
    report.items.map((i) => [i.id, i.status]),
    [
      ['white', 'changed'],
      ['yellow', 'unchanged'],
    ],
  );
});

test('diff.ts: MIN_DIFF_PIXELS decides what counts as changed', () => {
  const dir = tempDir();
  writeScenario(path.join(dir, 'captures'), ['ios']);
  const res = runScript('diff.ts', ['--captures', 'captures', '--out', 'out'], { STORYDIFF_FLAVOR: 'ios', MIN_DIFF_PIXELS: '4' }, dir);
  assert.equal(res.code, 0, res.stderr);
  const report = JSON.parse(fs.readFileSync(path.join(dir, 'out', 'report.json'), 'utf8')) as Report;
  assert.equal(report.items.find((i) => i.id === 'chip--tiny')?.status, 'changed');
});

test('diff.ts: empty settings mean the defaults; 0 counts any differing pixel, never none', () => {
  const run = (env: Record<string, string>) => {
    const dir = tempDir();
    writeScenario(path.join(dir, 'captures'), ['ios']);
    const res = runScript('diff.ts', ['--captures', 'captures', '--out', 'out'], { STORYDIFF_FLAVOR: 'ios', ...env }, dir);
    assert.equal(res.code, 0, res.stderr);
    const report: Report = JSON.parse(fs.readFileSync(path.join(dir, 'out', 'report.json'), 'utf8'));
    return report;
  };
  const defaults = run({ MIN_DIFF_PIXELS: '', PIXELMATCH_THRESHOLD: ' ' });
  assert.equal(defaults.minPixels, 20);
  assert.equal(defaults.threshold, 0.03);
  assert.deepEqual(defaults.totals, { changed: 4, added: 2, removed: 2, unchanged: 4 });

  const zero = run({ MIN_DIFF_PIXELS: '0', PIXELMATCH_THRESHOLD: '0' });
  assert.equal(zero.items.find((i) => i.id === 'chip--tiny')?.status, 'changed');
  assert.equal(zero.items.find((i) => i.id === 'button--ghost')?.status, 'unchanged', 'identical captures');
  assert.equal(run({ PIXELMATCH_THRESHOLD: '1' }).threshold, 1);
});

test('diff.ts: an invalid setting stops the run with a clear message', () => {
  const cases: [Record<string, string>, string][] = [
    [{ MIN_DIFF_PIXELS: 'abc' }, 'min-diff-pixels must be a whole number of pixels, 0 or more (got "abc")'],
    [{ MIN_DIFF_PIXELS: '-1' }, 'min-diff-pixels must be a whole number of pixels, 0 or more (got "-1")'],
    [{ MIN_DIFF_PIXELS: '2.5' }, 'min-diff-pixels must be a whole number of pixels, 0 or more (got "2.5")'],
    [{ MIN_DIFF_PIXELS: '99999999999999999999' }, 'min-diff-pixels must be a whole number of pixels, 0 or more'],
    [{ PIXELMATCH_THRESHOLD: 'x' }, 'pixelmatch-threshold must be a number from 0 to 1 (got "x")'],
    [{ PIXELMATCH_THRESHOLD: '1.5' }, 'pixelmatch-threshold must be a number from 0 to 1 (got "1.5")'],
    [{ PIXELMATCH_THRESHOLD: '-0.1' }, 'pixelmatch-threshold must be a number from 0 to 1 (got "-0.1")'],
    [{ PIXELMATCH_THRESHOLD: 'Infinity' }, 'pixelmatch-threshold must be a number from 0 to 1 (got "Infinity")'],
  ];
  for (const [env, message] of cases) {
    const dir = tempDir();
    writeScenario(path.join(dir, 'captures'), ['ios']);
    const res = runScript('diff.ts', ['--captures', 'captures', '--out', 'out'], { STORYDIFF_FLAVOR: 'ios', ...env }, dir);
    assert.equal(res.code, 1, JSON.stringify(env));
    assert.ok(res.stderr.includes(message), res.stderr);
    assert.ok(!fs.existsSync(path.join(dir, 'out', 'report.json')));
  }
});

test('diff.ts: a manifest may only name a PNG in its own folder', () => {
  const tamper = (side: string, id: string, change: (dir: string, m: ManifestEntry) => Partial<ManifestEntry>) => {
    const dir = tempDir();
    const captures = path.join(dir, 'captures');
    writeScenario(captures, ['ios']);
    fs.writeFileSync(path.join(dir, 'secret.png'), 'not for the report');
    const sideDir = path.join(captures, 'ios', side);
    editManifest(path.join(sideDir, 'manifest.json'), (m) => (m.id === id && m.theme === 'light' ? { ...m, ...change(sideDir, m) } : m));
    const res = runScript('diff.ts', ['--captures', 'captures', '--out', 'out'], { STORYDIFF_FLAVOR: 'ios' }, dir);
    assert.equal(res.code, 1, `${side} ${id}: ${res.stdout}`);
    assert.ok(!fs.existsSync(path.join(dir, 'out', 'report.json')));
    return res.stderr;
  };
  // Removed, added and changed stories alike.
  assert.match(
    tamper('base', 'badge--old', () => ({ file: '../../../secret.png' })),
    /names a file outside its folder: "..\/..\/..\/secret.png"/,
  );
  assert.match(
    tamper('head', 'badge--new', () => ({ file: '/etc/hosts' })),
    /names a file outside its folder: "\/etc\/hosts"/,
  );
  assert.match(
    tamper('head', 'button--primary', () => ({ file: '..' })),
    /names a file outside its folder/,
  );
  assert.match(
    tamper('head', 'badge--new', (dir, { file }) => {
      fs.writeFileSync(path.join(dir, String(file)), 'GIF89a');
      return {};
    }),
    /"badge--new__light.png" is not a valid PNG/,
  );
  assert.match(
    tamper('base', 'badge--old', (dir, { file }) => {
      fs.rmSync(path.join(dir, String(file)));
      fs.symlinkSync(path.join(dir, '..', '..', '..', 'secret.png'), path.join(dir, String(file)));
      return {};
    }),
    /points at a missing file or a link: "badge--old__light.png"/,
  );
});

test('diff.ts: stops for a screenshot that is empty or cut short, even when it is the same on both sides', () => {
  const whole = png(20, 20, [0, 0, 255, 255]);
  for (const bytes of [Buffer.alloc(0), whole.subarray(0, -20)]) {
    const dir = tempDir();
    const shots = [{ id: 'a', title: 'A', name: 'A', theme: 'light', png: bytes }];
    for (const side of ['base', 'head']) writeCapture(path.join(dir, 'captures/ios', side), 'ios', shots);
    const res = runScript('diff.ts', ['--captures', 'captures', '--out', 'out'], { STORYDIFF_FLAVOR: 'ios' }, dir);
    assert.equal(res.code, 1, res.stdout);
    assert.match(res.stderr, /"a__light\.png" is not a valid PNG/);
  }
});

test('diff.ts: a manifest that is cut off is named', () => {
  const dir = tempDir();
  writeScenario(path.join(dir, 'captures'), ['ios']);
  fs.writeFileSync(path.join(dir, 'captures/ios/head/manifest.json'), '[{"id":');
  const res = runScript('diff.ts', ['--captures', 'captures', '--out', 'out'], { STORYDIFF_FLAVOR: 'ios' }, dir);
  assert.equal(res.code, 1);
  assert.match(res.stderr, /^captures\/ios\/head\/manifest\.json is not valid JSON \(/);
});

test('diff.ts: a manifest with an entry it cannot read is named, with the field', () => {
  const dir = tempDir();
  writeScenario(path.join(dir, 'captures'), ['ios']);
  const entry = { id: 'a', title: 'A', name: 'A', platform: 'ios', theme: 'light', file: 7 };
  fs.writeFileSync(path.join(dir, 'captures/ios/head/manifest.json'), JSON.stringify([entry]));
  const res = runScript('diff.ts', ['--captures', 'captures', '--out', 'out'], { STORYDIFF_FLAVOR: 'ios' }, dir);
  assert.equal(res.code, 1);
  assert.match(res.stderr, /^captures\/ios\/head\/manifest\.json cannot be read: /);
  assert.match(res.stderr, /\[0\]\["file"\]/);
});

test("diff.ts: only the flavor's platforms are compared", () => {
  const dir = tempDir();
  writeScenario(path.join(dir, 'captures'), ['android']);
  const res = runScript('diff.ts', ['--captures', 'captures', '--out', 'out'], { STORYDIFF_FLAVOR: 'ios' }, dir);
  assert.equal(res.code, 1);
  assert.match(res.stderr, /No platform captures in captures/);
});

test('diff.ts: usage and a missing flavor', () => {
  const dir = tempDir();
  assert.match(runScript('diff.ts', [], { STORYDIFF_FLAVOR: 'ios' }, dir).stderr, /Usage: diff.ts --captures <dir> --out <dir>/);
  writeScenario(path.join(dir, 'captures'), ['ios']);
  const res = runScript('diff.ts', ['--captures', 'captures', '--out', 'out'], {}, dir);
  assert.notEqual(res.code, 0);
  assert.match(res.stderr, /Set STORYDIFF_FLAVOR/);
});

test('diff.ts (react-native): accessibility results, and which issues are new', () => {
  const dir = tempDir();
  const captures = path.join(dir, 'captures');
  writeScenario(captures, ['ios']);
  const rule = (id: string, targets: string[]) => ({
    id,
    impact: 'serious',
    help: 'h',
    helpUrl: 'u',
    nodes: targets.map((t) => ({ target: [t], html: '', failureSummary: '' })),
  });
  // Primary had the close button's issue in the base; the head adds the caption's.
  const withA11y = (side: string, results: Record<string, ReturnType<typeof rule>[]>) => {
    editManifest(path.join(captures, 'ios', side, 'manifest.json'), (m) =>
      m.file ? { ...m, a11y: { violations: results[`${m.id}__${m.theme}`] ?? [], incomplete: [] } } : m,
    );
  };
  withA11y('base', { 'button--primary__light': [rule('native-touchable-name', ['close'])] });
  withA11y('head', {
    'button--primary__light': [rule('native-touchable-name', ['close']), rule('native-text-contrast', ['caption'])],
    'badge--new__light': [rule('native-target-size', ['x'])],
    'button--ghost__light': [rule('native-target-size', ['y'])],
  });
  // Ghost fails on the base: an error, so its issues are neither counted nor new.
  editManifest(path.join(captures, 'ios/base/manifest.json'), (m) =>
    m.id === 'button--ghost' && m.theme === 'light' ? { ...m, file: null, a11y: undefined } : m,
  );
  const res = runScript('diff.ts', ['--captures', 'captures', '--out', 'out'], { STORYDIFF_FLAVOR: 'react-native' }, dir);
  assert.equal(res.code, 0, res.stderr);
  const report = JSON.parse(fs.readFileSync(path.join(dir, 'out', 'report.json'), 'utf8')) as Report;
  const item = (id: string, theme = 'light') => report.items.find((i) => i.id === id && i.theme === theme);
  assert.deepEqual(item('button--primary')?.a11y?.newViolations, ['native-text-contrast']);
  assert.equal(item('button--primary')?.a11y?.newNodes, 1);
  assert.deepEqual(item('badge--new')?.a11y?.newViolations, ['native-target-size'], 'a new story: all new');
  assert.equal(item('badge--old')?.a11y?.violations.length, 0, "removed: the base's results");
  assert.equal(item('button--ghost'), undefined);
  assert.ok(report.errors?.some((e) => e.id === 'button--ghost' && e.side === 'base'));
  assert.deepEqual(report.a11yTotals, { stories: 2, violations: 3, new: 2 });
  // Without results in the manifests, the report has none either.
  const plain = tempDir();
  writeScenario(path.join(plain, 'captures'), ['ios']);
  assert.equal(runScript('diff.ts', ['--captures', 'captures', '--out', 'out'], { STORYDIFF_FLAVOR: 'react-native' }, plain).code, 0);
  const without = JSON.parse(fs.readFileSync(path.join(plain, 'out', 'report.json'), 'utf8')) as Report;
  assert.equal(without.a11yTotals, undefined);
  assert.ok(without.items.every((i) => !i.a11y));
});

test('diff.ts (react-native): every element counts, not only the 20 a rule lists', () => {
  const targets = Array.from({ length: 25 }, (_, i) => `button ${i + 1}`);
  const fixedThird = targets.toSpliced(2, 1);
  const dir = tempDir();
  writeScenario(path.join(dir, 'captures'), ['ios']);
  for (const [side, all] of Object.entries({ base: targets, head: fixedThird })) {
    const nodes = all.slice(0, 20).map((t) => ({ target: [t], html: '', failureSummary: '' }));
    const rule = { id: 'native-touchable-name', impact: 'critical', help: 'h', helpUrl: 'u', nodes, allTargets: all };
    editManifest(path.join(dir, 'captures/ios', side, 'manifest.json'), (m) =>
      m.id === 'button--primary' && m.theme === 'light' ? { ...m, a11y: { violations: [rule], incomplete: [] } } : m,
    );
  }
  const res = runScript('diff.ts', ['--captures', 'captures', '--out', 'out'], { STORYDIFF_FLAVOR: 'react-native' }, dir);
  assert.equal(res.code, 0, res.stderr);
  const report: Report = JSON.parse(fs.readFileSync(path.join(dir, 'out', 'report.json'), 'utf8'));
  const a11y = report.items.find((i) => i.a11y)?.a11y;
  assert.deepEqual(a11y?.newViolations, [], 'the 21st is listed now, but the base had it');
  assert.deepEqual(report.a11yTotals, { stories: 1, violations: 24, new: 0 });
});
