/* oxlint-disable typescript/no-unsafe-type-assertion */
// The CLI on the stories of a React Native app and of an iOS app, on a fake simulator (fake-device.ts).
// On macOS only.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import type { Report } from '../src/report.ts';
import { becomeApp, buildsOf, installExpo, log, project, stories, storydiff, type AppResult } from './fake-device.ts';
import { gitIn, isRunning, type Result } from './helpers.ts';

// A Mac without Xcode is enough: xcrun is the shim, and plutil comes with macOS.
describe('storydiff on a fake simulator', { concurrency: true, skip: process.platform !== 'darwin' }, () => {
  for (const { title, isStubborn } of [
    { title: 'on a signal', isStubborn: false },
    { title: 'when a second signal comes while the install is still stopping', isStubborn: true },
  ]) {
    it(`stops --base-install and what it started, and removes the base checkout: ${title}`, async () => {
      const dev = await project();
      const pidFile = path.join(dev.dir, 'install.pid');
      const install = path.join(dev.dir, 'install.mjs');
      fs.writeFileSync(
        install,
        `import fs from 'node:fs';
${isStubborn ? "process.on('SIGTERM', () => {});" : ''}
fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
setInterval(() => {}, 1000);`,
      );
      let isLeft = true;
      // The shell ends on the first signal, also when the install it started does not.
      const r = await storydiff(dev, ['--base-install', `"${process.execPath}" "${install}" && true`], {}, (child) => {
        const poll = setInterval(() => {
          if (!fs.existsSync(pidFile) || !fs.readFileSync(pidFile, 'utf8')) return; // not installing yet
          clearInterval(poll);
          const pid = Number(fs.readFileSync(pidFile, 'utf8'));
          child.once('exit', () => {
            isLeft = isRunning(pid);
            if (isLeft) process.kill(pid, 'SIGKILL'); // it holds the output open: the test would not end
          });
          child.kill('SIGTERM');
          if (isStubborn) setTimeout(() => child.kill('SIGTERM'), 500);
        }, 50);
        child.once('exit', () => clearInterval(poll));
      });
      assert.ok(fs.existsSync(pidFile), log(r));
      assert.equal(isLeft, false, 'the install is still running');
      assert.equal(r.status, 143, log(r));
      assert.equal(gitIn(dev.app)('worktree', 'list').stdout.trim().split('\n').length, 1);
    });
  }

  it("keeps Metro's log of a review whose capture failed: the error names it", async () => {
    const r = await storydiff(await project(), ['--review', '--start-command', 'echo no such bundle; exit 3']);
    assert.equal(r.status, 1, log(r));
    const file = /Metro's output is in (.*metro\.log)/.exec(r.stderr)?.[1];
    assert.ok(file, log(r));
    assert.match(fs.readFileSync(file, 'utf8'), /no such bundle/);
  });

  it('exits 143 on SIGTERM during a capture too', async () => {
    const dev = await project();
    const r = await storydiff(dev, [], {}, (child) => {
      const poll = setInterval(() => {
        if (!fs.existsSync(path.join(dev.state, 'selections'))) return; // not capturing yet
        clearInterval(poll);
        child.kill('SIGTERM');
      }, 50);
      child.once('exit', () => clearInterval(poll));
    });
    assert.equal(r.status, 143, log(r));
  });

  it('takes the base screenshots again when a setting that changes them did', async () => {
    const REUSED = /Reusing the cached screenshots/;
    const first = await project();
    fs.cpSync(path.join(first.app, '.rnstorybook'), path.join(first.app, 'other-storybook'), { recursive: true });
    gitIn(first.app)('add', 'other-storybook');
    gitIn(first.app)('commit', '-q', '-m', 'another Storybook');
    const library = path.join(first.dir, 'library');
    fs.mkdirSync(library);
    gitIn(library)('init', '-q', '-b', 'main');
    gitIn(library)('commit', '-q', '--allow-empty', '-m', 'library');
    gitIn(first.app)('-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', library, 'library');
    gitIn(first.app)('commit', '-q', '-m', 'a submodule');
    gitIn(first.app)('submodule', '--quiet', 'deinit', '--force', 'library');
    const r = await storydiff(first, []);
    assert.equal(r.status, 0, log(r));
    assert.match(r.stdout, /0 changed · 0 added · 0 removed · 2 unchanged/);
    assert.doesNotMatch(r.stdout, REUSED);

    /** Another run with that cache at hand, on a device of its own. */
    const again = async (args: string[], env: NodeJS.ProcessEnv = {}, sdk = 58, change?: (app: string) => void): Promise<Result> => {
      const dev = await project();
      fs.rmSync(dev.app, { recursive: true });
      fs.cpSync(first.app, dev.app, { recursive: true });
      installExpo(dev, sdk);
      change?.(dev.app);
      const next = await storydiff(dev, args, env);
      assert.equal(next.status, 0, log(next));
      return next;
    };
    const runs: [string, string[], NodeJS.ProcessEnv?, number?, ((app: string) => void)?][] = [
      ['--no-a11y', ['--no-a11y']],
      ['--config-path', ['--config-path', 'other-storybook']],
      ['--start-command', ['--start-command', `${first.env.STORYDIFF_START_COMMAND} --clear`]],
      ['--ignore-story-names', ['--ignore-story-names', 'Nothing']],
      ['--base-install', ['--base-install', 'true']],
      ['STORYDIFF_SCREENSHOT_MASK', [], { STORYDIFF_SCREENSHOT_MASK: 'alpha' }],
      ['the Expo SDK', [], {}, 59],
      [
        'a submodule that is no longer empty',
        [],
        {},
        58,
        (app) => void gitIn(app)('-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'update', '--init'),
      ],
      ['a .env file', [], {}, 58, (app) => fs.writeFileSync(path.join(app, '.env'), '')],
      [
        'another model of iPhone under the same name',
        [],
        {},
        58,
        (app) => {
          const file = path.join(app, '..', 'state', 'devices.json');
          const type = '"deviceTypeIdentifier":"com.apple.CoreSimulator.SimDeviceType.iPhone-17","udid"';
          fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('"udid"', type));
        },
      ],
      [
        'an update of Expo Go',
        [],
        {},
        58,
        (app) => {
          const file = path.join(app, '..', 'state', 'ExpoGo.app', 'Info.plist');
          fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('58.0.9', '58.0.10'));
        },
      ],
      ['another dependency', [], {}, 58, (app) => fs.writeFileSync(path.join(app, 'node_modules', '.package-lock.json'), '{}')],
    ];
    const [same, ...others] = await Promise.all([again([]), ...runs.map(([, ...run]) => again(...run))]);
    assert.match(same.stdout, REUSED);
    others.forEach((other, i) => assert.doesNotMatch(other.stdout, REUSED, runs[i]?.[0]));
  });

  it('keeps a screenshot of each unchanged story, unless --no-unchanged-screenshots', async () => {
    for (const [args, images] of [
      [[], stories.map((s) => ({ after: `${s.id}__iPhone-18-Pro-Max__light.after.webp` }))],
      [['--no-unchanged-screenshots'], stories.map(() => undefined)],
    ] as const) {
      const dev = await project();
      const r = await storydiff(dev, [...args]);
      assert.equal(r.status, 0, log(r));
      const report = JSON.parse(fs.readFileSync(path.join(dev.app, '.storydiff', 'out', 'report.json'), 'utf8')) as Report;
      assert.equal(report.totals.unchanged, stories.length);
      assert.deepEqual(
        report.items.map((i) => i.images),
        images,
      );
    }
  });

  it('keeps the results when the HTML report cannot be written, and names the flag that makes it smaller', async () => {
    for (const [args, isHinted] of [
      [[], true],
      [['--no-unchanged-screenshots'], false],
    ] as const) {
      const dev = await project();
      // What a report too large for one string does: html-report.ts throws.
      const broken = path.join(dev.dir, 'broken.mjs');
      fs.writeFileSync(broken, "if (process.argv[1].endsWith('html-report.ts')) throw new RangeError('Invalid string length');");
      const r = await storydiff(dev, ['--json', ...args], { NODE_OPTIONS: `--import ${broken}` });
      assert.equal(r.status, 1, log(r));
      assert.match(r.stderr, /Writing the HTML report failed/);
      assert.equal(r.stderr.includes('pass --no-unchanged-screenshots'), isHinted, r.stderr);
      const json = JSON.parse(r.stdout) as { report?: string; reportJson: string; totals: Report['totals']; warnings: string[] };
      assert.equal(json.report, undefined);
      assert.equal(json.totals.unchanged, stories.length);
      assert.ok(fs.existsSync(json.reportJson));
      assert.match(json.warnings.join(), /Writing the HTML report failed/);
    }
  });

  it('says that the stories it could not capture are not compared, and lists them', async () => {
    const gone = stories[1]?.id;
    assert.ok(gone);
    const r = await storydiff(await project({ goneAt: gone }), ['--json', '--fail-on-changes']);
    assert.equal(r.status, 1, log(r));
    assert.match(
      r.stderr,
      /Some stories could not be captured \(see above\): they are not compared, and are listed again below the totals\.\n/,
    );
    assert.match(
      r.stderr,
      /· 1 not captured\n\n! Not compared: 1 screenshot could not be taken\n {2}✗ Button › Primary \[iPhone 18 Pro Max light\]/,
    );
    const { errors } = JSON.parse(r.stdout) as { errors: { key: string }[] };
    assert.deepEqual(
      errors.map((e) => e.key),
      [`${gone}__iPhone-18-Pro-Max__light`],
    );
  });
});

describe('storydiff on an iOS app', { concurrency: true, skip: process.platform !== 'darwin' }, () => {
  const IOS_APP = { 'App.xcodeproj/project.pbxproj': '', 'App/Stories.swift': 'import Storydiff\n' };

  it('tests the app of each side, in build folders of their own, and keeps the base', async () => {
    const dev = await project();
    becomeApp(dev, IOS_APP);
    const r = await storydiff(dev, ['--json', '--test', 'AppTests/Stories']);
    assert.equal(r.status, 0, log(r));
    const json = JSON.parse(r.stdout) as AppResult;
    assert.deepEqual([json.platform, json.devices.map((d) => d.name)], ['ios', ['iPhone 18 Pro Max']]);
    assert.deepEqual(json.totals, { changed: 1, added: 0, removed: 0, unchanged: 0 });
    assert.deepEqual(json.accessibility, { checked: false, reason: 'Accessibility is checked only for web and React Native stories.' });
    const [head, base] = buildsOf(dev);
    assert.equal(head?.[0], fs.realpathSync(dev.app));
    assert.match(base?.[0] ?? '', /storydiff-base-/);
    const products = [head, base].map((build) => {
      assert.match(build?.[1] ?? '', /^test -project App\.xcodeproj -scheme App .*id=29B0C565\S+ -only-testing:AppTests\/Stories /);
      return /-derivedDataPath (\S+)/.exec(build?.[1] ?? '')?.[1];
    });
    assert.equal(products[0], path.join(fs.realpathSync(dev.app), '.storydiff', 'DerivedData'));
    assert.match(products[1] ?? '', /\.storydiff\/run-[^/]+\/DerivedData$/);
    assert.ok(!fs.existsSync(path.join(dev.state, 'launches')), 'Expo Go is not used');

    assert.match((await storydiff(dev, ['--test', 'AppTests/Stories'])).stdout, /Reusing the cached screenshots/);
    const other = await storydiff(dev, ['--test', 'AppTests/Stories', '--scheme', 'App Dev']);
    assert.doesNotMatch(other.stdout, /Reusing the cached/);
    assert.match(buildsOf(dev).at(-1)?.[1] ?? '', /-scheme App Dev /);
  });

  it('says where the logs are when a build fails, and what the base can be missing', async () => {
    const dev = await project();
    becomeApp(dev, IOS_APP);
    gitIn(dev.app)('rm', '-q', '--cached', 'shot.png');
    gitIn(dev.app)('commit', '-q', '-m', 'a file that only this machine has');
    const r = await storydiff(dev, []);
    assert.equal(r.status, 1, log(r));
    assert.match(r.stderr, /! \w+ has only the files that are committed\. .*pass --base-install/);
    const logs = /Capturing \w+ on the device failed \(see above\)\. The logs are in (.*)/.exec(r.stderr)?.[1];
    assert.match(fs.readFileSync(path.join(logs ?? '', 'xcodebuild.log'), 'utf8'), /no such file or directory.*shot\.png/);
    const installed = await storydiff(dev, ['--base-install', `cp "${dev.app}/shot.png" .`]);
    assert.equal(installed.status, 0, log(installed));
    assert.match(installed.stdout, /0 changed · 0 added · 0 removed · 1 unchanged/);
  });

  it('says that no story is missing when only another test failed', async () => {
    const dev = await project({ hasFailingTest: true });
    becomeApp(dev, IOS_APP);
    const r = await storydiff(dev, []);
    assert.equal(r.status, 0, log(r));
    assert.match(r.stderr, /All stories were captured, but the test run failed .* with --test\./);
    assert.match(r.stderr, /The capture of \w+ failed in part: its screenshots are used for this run only, not cached/);
    assert.doesNotMatch(r.stderr, /could not be captured/);
  });

  it('says what an app without stories needs', async () => {
    const dev = await project();
    becomeApp(dev, { ...IOS_APP, 'App/Stories.swift': 'import SwiftUI\n' });
    const r = await storydiff(dev, []);
    assert.equal(r.status, 1, log(r));
    assert.match(r.stderr, /There are no stories to compare .*tree\/main\/actions\/ios/);
  });
});
