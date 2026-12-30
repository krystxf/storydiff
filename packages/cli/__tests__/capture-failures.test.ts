/* oxlint-disable typescript/no-unsafe-type-assertion */
// capture.ts on stories that go wrong: ones that are broken or throw, ones that freeze or crash their page
// or the browser, and one whose snapshot would be wrong. What can still be captured is.
//
//   pnpm --filter storydiff-cli test
//   (needs Chromium: cd packages/cli && pnpm exec playwright install chromium)

import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { before, describe, it } from 'node:test';

import type { Report } from '../src/report.ts';
import { buildStorybook, descendants, manifestOf, ok, readPng, reportOf, root, script, tempDir, type FixtureStory } from './helpers.ts';

const tmp = tempDir('storydiff-capture-failures-');

describe('a story that cannot be captured', () => {
  const dir = path.join(tmp, 'broken');
  const ok1: FixtureStory = { id: 'fine--story', title: 'UI/Fine', name: 'Story', width: 100, height: 20, color: '#ff0000' };
  const flaky: FixtureStory = { id: 'flaky--story', title: 'UI/Flaky', name: 'Story', width: 100, height: 20, color: '#00ff00' };
  /** Capture `stories` in light as `side`; the exit status is not checked (it is 1 when a story failed). */
  const captureSide = (side: string, stories: FixtureStory[]): { status: number | null; shots: string } => {
    buildStorybook(path.join(dir, side), stories);
    const shots = path.join(dir, `shots-${side}`);
    const r = script(
      'capture.ts',
      ['--static', path.join(dir, side, 'storybook-static'), '--out', shots, '--themes', 'light', '--no-a11y'],
      dir,
    );
    return { status: r.status, shots };
  };
  const diff = (base: string, head: string, name: string): Report => {
    const out = path.join(dir, `out-${name}`);
    ok(script('diff.ts', ['--base', base, '--head', head, '--out', out], dir));
    return reportOf(out);
  };

  it('is recorded with its error, and the others are captured', () => {
    const { status, shots } = captureSide('broken', [ok1, { ...flaky, broken: true }]);
    assert.equal(status, 1);
    const manifest = manifestOf(shots);
    assert.equal(manifest.find((m) => m.id === 'fine--story')!.file, 'fine--story__light.png');
    const failed = manifest.find((m) => m.id === 'flaky--story')!;
    assert.equal(failed.file, null);
    assert.match(failed.error ?? '', /Content Security Policy/);
  });

  it('is an error in the report, never an added or removed story', () => {
    const fine = captureSide('fine', [ok1, flaky]).shots;
    const broken = path.join(dir, 'shots-broken');
    for (const [base, head, side] of [
      [broken, fine, 'base'],
      [fine, broken, 'head'],
      [broken, broken, 'both'],
    ] as const) {
      const report = diff(base, head, side);
      assert.deepEqual(report.totals, { changed: 0, added: 0, removed: 0, unchanged: 1 }, side);
      assert.deepEqual(
        report.items.map((i) => i.id),
        ['fine--story'],
        side,
      );
      assert.equal(report.errors?.length, 1, side);
      const [error] = report.errors;
      assert.deepEqual(
        { ...error, error: undefined },
        {
          key: 'flaky--story__light',
          id: 'flaky--story',
          title: 'UI/Flaky',
          name: 'Story',
          theme: 'light',
          side,
          error: undefined,
        },
      );
      assert.match(error?.error ?? '', /Content Security Policy/);
    }
    assert.equal(diff(fine, fine, 'none').errors, undefined);
  });
});

describe('a story that throws, without --story-errors', () => {
  it('has the same picture in each run, with its whole message', () => {
    const dir = path.join(tmp, 'throws');
    const box = { title: 'Box', width: 100, height: 20, color: '#ff0000' };
    const messages = [
      'No theme provider',
      'Cannot load {origin}/theme.js',
      'Bad theme\nOne problem:\n  at colors.primary',
      'Bad theme\nOne problem:\n  at colors.accent',
    ];
    buildStorybook(
      dir,
      messages.map((throws, n) => ({ ...box, id: `box--${n}`, name: `Box ${n}`, throws })),
    );
    const pictures = ['one', 'two'].map((run) => {
      const shots = path.join(dir, run);
      ok(script('capture.ts', ['--static', path.join(dir, 'storybook-static'), '--out', shots, '--no-a11y'], dir));
      return manifestOf(shots).map(({ file }) => fs.readFileSync(path.join(shots, file!), 'base64'));
    });
    messages.forEach((message, n) => assert.ok(pictures[0]![n] === pictures[1]![n], message));
    assert.equal(new Set(pictures[0]).size, messages.length);
  });

  describe('on the base, in the report', () => {
    const dir = path.join(tmp, 'throws-report');
    let log = '';
    let report: Report;
    before(() => {
      const box: FixtureStory = {
        id: 'repaired--story',
        title: 'Box',
        name: 'Story',
        width: 100,
        height: 20,
        color: '#ff0000',
        a11y: 'img',
      };
      const base = [
        { ...box, throws: 'No label', portal: '#00ff00' },
        { ...box, id: 'gone--story', throws: 'No data' },
      ];
      for (const [side, stories, args] of [
        ['base', base, []],
        ['head', [box], ['--story-errors']],
      ] as const) {
        buildStorybook(path.join(dir, side), [...stories]);
        log += ok(script('capture.ts', ['--static', `${side}/storybook-static`, '--out', `shots-${side}`, ...args], dir)).stderr;
      }
      ok(script('diff.ts', ['--base', 'shots-base', '--head', 'shots-head', '--out', 'out'], dir));
      report = reportOf(path.join(dir, 'out'));
    });

    it('is shown by its screenshot, which has the error screen: a snapshot of it would be empty', () => {
      assert.equal(report.errors, undefined);
      assert.deepEqual(
        report.items.map((i) => [i.id, i.status, i.images?.before, i.snapshots]),
        [
          ['gone--story', 'removed', 'gone--story__light.before.png', undefined],
          ['repaired--story', 'changed', 'repaired--story__light.before.png', { after: 'repaired--story__light.after.snapshot.json' }],
        ],
      );
    });

    it('has the whole error screen in it, also when a dialog of the story is still open', () => {
      for (const { images } of report.items) assert.equal(readPng(path.join(dir, 'out', images?.before ?? '')).width, 2560, images?.before);
    });

    it('is named in the log, with its error', () => {
      for (const [id, message] of Object.entries({ repaired: 'No label', gone: 'No data' }))
        assert.ok(log.includes(`! ${id}--story [light]: The story threw an error: ${message}`), log);
    });

    it('does not pass for a story without accessibility issues, which would make those of the head new', () => {
      assert.deepEqual(
        report.items.map((i) => i.a11y?.newNodes),
        [undefined, 0],
      );
    });
  });
});

describe('a story that freezes or crashes its page', () => {
  // Longer than capture.ts gives one story: only that limit ends a page that freezes after its last check that it answers.
  it('is the only one that is not captured', { timeout: 480_000 }, async () => {
    const dir = path.join(tmp, 'frozen');
    // A story that asks for this has its page killed, or the whole browser.
    const server = http.createServer(({ url }) => {
      if (url === '/quit') {
        const [browser] = descendants(child.pid ?? 0);
        assert.ok(browser);
        return void process.kill(browser, 'SIGKILL');
      }
      const commands = descendants(child.pid ?? 0).map((pid) => ({
        pid,
        command: execFileSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' }),
      }));
      for (const { pid, command } of commands) if (command.includes('--type=renderer')) process.kill(pid, 'SIGKILL');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const crash = `${origin}/crash`;
    const box = { title: 'Box', width: 100, height: 20, color: '#ff0000' };
    buildStorybook(dir, [
      { ...box, id: 'frozen--loading', name: 'Loading', freezes: 0 },
      { ...box, id: 'fine--one', name: 'One' },
      { ...box, id: 'crashed--story', name: 'Crashed', loads: [crash] },
      { ...box, id: 'fine--two', name: 'Two' },
      // Not shown, so that only the snapshot asks for it: this one is captured, without a snapshot.
      { ...box, id: 'crashed--snapshot', name: 'Snapshot', child: `display:none;background:url(${crash})` },
      { ...box, id: 'fine--three', name: 'Three' },
      { ...box, id: 'frozen--rendered', name: 'Rendered', freezes: 300 },
      { ...box, id: 'fine--four', name: 'Four' },
      // Without a browser no story after it can be captured, but the ones before it are kept.
      { ...box, id: 'gone--browser', name: 'Browser', loads: [`${origin}/quit`] },
      { ...box, id: 'gone--after', name: 'After' },
    ]);
    const shots = path.join(dir, 'shots');
    const args = ['--static', path.join(dir, 'storybook-static'), '--out', shots, '--no-a11y', '--concurrency', '1'];
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(root, 'src', 'capture.ts'), ...args], {
      timeout: 470_000,
    });
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk: Buffer) => (output += chunk.toString()));
    const status = await new Promise((resolve) => child.on('close', resolve));
    server.closeAllConnections();
    server.close();
    assert.equal(status, 1, output);
    const errors = Object.fromEntries(manifestOf(shots).map((m) => [m.id, m.error]));
    assert.match(errors['frozen--loading'] ?? '', /^Waited 30 seconds for the story's page/);
    assert.match(errors['crashed--story'] ?? '', /crashed/);
    assert.match(errors['frozen--rendered'] ?? '', /^Waited \d+ seconds for/);
    for (const id of ['gone--browser', 'gone--after']) assert.match(errors[id] ?? '', /closed/, id);
    assert.match(output, /! crashed--snapshot \[light\]: no snapshot: .*crashed/);
    for (const id of ['fine--one', 'fine--two', 'crashed--snapshot', 'fine--three', 'fine--four']) assert.equal(errors[id], undefined, id);
  });
});

describe('a browser that dies while a page opens', () => {
  it('ends the capture, and the stories before are kept', () => {
    const dir = path.join(tmp, 'dies');
    const box = { title: 'Box', width: 100, height: 20, color: '#ff0000' };
    buildStorybook(
      dir,
      ['one', 'two', 'three'].map((name) => ({ ...box, id: `box--${name}`, name })),
    );
    // Playwright never answers for a page that was being opened, so the moment has to be right: kill it as the second one opens.
    const preload = path.join(dir, 'preload.mjs');
    fs.writeFileSync(
      preload,
      `import { execFileSync } from 'node:child_process';
      import { createRequire } from 'node:module';
      const { chromium } = createRequire(${JSON.stringify(import.meta.filename)})('playwright');
      const launch = chromium.launch.bind(chromium);
      let pages = 0;
      chromium.launch = async (options) => {
        const browser = await launch(options);
        const newContext = browser.newContext.bind(browser);
        browser.newContext = async (settings) => {
          const context = await newContext(settings);
          const newPage = context.newPage.bind(context);
          context.newPage = () => {
            const page = newPage();
            if (++pages === 2)
              for (const row of execFileSync('ps', ['-Ao', 'pid=,ppid=,comm='], { encoding: 'utf8' }).split('\\n')) {
                const [pid, parent, ...name] = row.trim().split(/\\s+/);
                if (Number(parent) !== process.pid || name.at(-1) === 'ps') continue;
                try {
                  process.kill(Number(pid), 'SIGKILL');
                } catch (e) {
                  // Under load ps also lists a child that is ending. Thrown from here, the error would leave the page above
                  // without anyone to handle its rejection, which ends the capture in the middle of its manifest.
                  if (e.code !== 'ESRCH') throw e;
                }
              }
            return page;
          };
          return context;
        };
        return browser;
      };`,
    );
    const shots = path.join(dir, 'shots');
    const args = ['--static', path.join(dir, 'storybook-static'), '--out', shots, '--no-a11y', '--concurrency', '1'];
    const NODE_OPTIONS = `--disable-warning=ExperimentalWarning --import=${preload}`;
    const r = script('capture.ts', args, dir, { NODE_OPTIONS });
    assert.equal(r.status, 1, `${r.stdout}\n${r.stderr}`);
    const [first, ...others] = manifestOf(shots);
    assert.equal(first?.file, 'box--one__light.png');
    assert.deepEqual(
      others.map((m) => m.error),
      ['The browser was closed', 'The browser was closed'],
    );
  });
});

describe('a story whose copy lacks an element', () => {
  it('is captured without a snapshot, which would show the styles of other elements', () => {
    const dir = path.join(tmp, 'grows');
    buildStorybook(dir, [{ id: 'grows--one', title: 'Grows', name: 'One', width: 100, height: 20, color: '#ff0000', grows: true }]);
    const shots = path.join(dir, 'shots');
    const args = ['--static', path.join(dir, 'storybook-static'), '--out', shots, '--themes', 'light', '--no-a11y'];
    const { stdout, stderr } = ok(script('capture.ts', args, dir));
    assert.match(stdout + stderr, /! grows--one \[light\]: no snapshot: .*its copy lacks some of its elements/);
    const [shot] = manifestOf(shots);
    assert.ok(shot?.file);
    assert.equal(shot.snapshot, undefined);
  });
});
