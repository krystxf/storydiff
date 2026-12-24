/* oxlint-disable typescript/no-unsafe-type-assertion */
// capture.ts and diff.ts on stories that the shared fixture does not have: ids that are not ASCII.
//
//   npm test        (needs Chromium: npx playwright install chromium)

import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import { PNG } from 'pngjs';

import { safeId as nativeSafeId, storyKey as nativeStoryKey } from '../../native-core/scripts/story-key.ts';
import { safeId, storyKey, type ManifestEntry, type Report } from '../src/lib.ts';
import { buildStorybook, descendants, isRunning, ok, readJson, readPng, root, script, tempDir, type FixtureStory } from './helpers.ts';

const tmp = tempDir('storydiff-capture-');
const manifestOf = (dir: string): ManifestEntry[] => readJson<ManifestEntry[]>(path.join(dir, 'manifest.json'));
const reportOf = (dir: string): Report => readJson<Report>(path.join(dir, 'report.json'));
const corner = (file: string): number[] => [...readPng(file).data.subarray(0, 3)];

describe('story ids that are not filename-safe', () => {
  const STORIES = [
    { id: 'ボタン--primary', title: 'UI/ボタン', name: 'Primary', width: 100, height: 20, color: '#ff0000' },
    { id: 'カード--primary', title: 'UI/カード', name: 'Primary', width: 100, height: 20, color: '#00ff00' },
    { id: 'button--primary', title: 'UI/Button', name: 'Primary', width: 100, height: 20, color: '#0000ff' },
    { id: `${'long-'.repeat(60)}-story`, title: 'UI/Long', name: 'Story', width: 100, height: 20, color: '#ffffff' },
  ] satisfies [FixtureStory, ...FixtureStory[]];

  it('keeps ids that are safe already, and tells apart the others', () => {
    assert.equal(safeId('button--primary'), 'button--primary');
    assert.equal(storyKey('button--primary', 'dark'), 'button--primary__dark');
    assert.notEqual(safeId('ボタン--primary'), safeId('カード--primary'));
    assert.equal(safeId('ボタン--primary'), safeId('ボタン--primary'));
    assert.match(safeId('ボタン--primary'), /^-----primary_[0-9a-f]{8}$/);
    const long = 'a'.repeat(200);
    assert.equal(safeId(long), long);
    assert.match(safeId(`${long}b`), /^a{180}_[0-9a-f]{8}$/);
    assert.notEqual(safeId(`${long}b`), safeId(`${long}c`));
  });

  it('names them the same in native-core, which has its own copy of safeId()', () => {
    // The React Native capture and the native diff name files with the copy, the CLI's diff with this one.
    const ids = [
      'button--primary',
      'Button--Primary',
      'BUTTON--primary',
      'v1.0_beta--a-b',
      'ボタン--primary',
      'カード--primary',
      '按钮--默认',
      '🙂--primary',
      '👩‍👩‍👧--family',
      'é--composed',
      'e\u0301--decomposed',
      'ui/button--primary',
      '../up--one',
      'with space--a b',
      `${'long-'.repeat(60)}--name`,
      `${'ボ'.repeat(300)}--name`,
      '',
    ];
    for (const id of ids) {
      assert.equal(nativeSafeId(id), safeId(id), id);
      for (const theme of ['light', 'dark']) assert.equal(nativeStoryKey('ios', id, theme), `ios__${storyKey(id, theme)}`, id);
    }
    assert.equal(new Set(ids.map(nativeSafeId)).size, ids.length, 'and no two share a name');
  });

  it('captures each into a file of its own, and reports each under a key of its own', () => {
    const dir = path.join(tmp, 'unicode');
    buildStorybook(dir, STORIES);
    const shots = path.join(dir, 'shots');
    ok(script('capture.ts', ['--static', path.join(dir, 'storybook-static'), '--out', shots, '--themes', 'light', '--no-a11y'], dir));
    const manifest = manifestOf(shots);
    assert.equal(new Set(manifest.map((m) => m.file)).size, 4);
    assert.equal(manifest.find((m) => m.id === 'button--primary')!.file, 'button--primary__light.png');
    const colors = Object.fromEntries(manifest.map((m) => [m.id, corner(path.join(shots, m.file!))]));
    delete colors[STORIES[3].id];
    assert.deepEqual(colors, { 'ボタン--primary': [255, 0, 0], 'カード--primary': [0, 255, 0], 'button--primary': [0, 0, 255] });

    const out = path.join(dir, 'out');
    ok(script('diff.ts', ['--base', shots, '--head', shots, '--out', out], dir));
    const report = reportOf(out);
    assert.deepEqual(report.totals, { changed: 0, added: 0, removed: 0, unchanged: 4 });
    const keys = report.items.map((i) => i.key);
    assert.equal(new Set(keys).size, 4);
    assert.ok(keys.includes('button--primary__light'));
    // The report groups a story's themes by stripping `__<theme>` from its key.
    assert.ok(report.items.every((i) => i.key === `${safeId(i.id)}__light`));
  });
});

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
});

describe('a story that takes long to load', () => {
  const dir = path.join(tmp, 'loading');
  const GREEN = [0, 255, 0];
  const RED = [255, 0, 0];
  const box = { title: 'Slow', width: 100, height: 20, color: '#ff0000' };
  /** Answers /<n> after n milliseconds with a green pixel; /never not at all, and /events with a stream. */
  const server = http.createServer((request, response) => {
    const wait = Number(request.url!.slice(1));
    response.setHeader('access-control-allow-origin', '*');
    if (request.url === '/events') response.writeHead(200, { 'content-type': 'text/event-stream' }).write('data: 1\n\n');
    else if (wait) setTimeout(() => response.setHeader('content-type', 'image/png').end(PIXEL), wait);
  });
  const png = new PNG({ width: 1, height: 1 });
  png.data.set([0, 255, 0, 255]);
  const PIXEL = PNG.sync.write(png);
  const shots = path.join(dir, 'shots');
  let output = '';
  const entry = (id: string): ManifestEntry => manifestOf(shots).find((m) => m.id === id)!;
  const color = (id: string): number[] => corner(path.join(shots, entry(id).file!));

  before(async () => {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const at = (name: string | number): string => `http://127.0.0.1:${(server.address() as AddressInfo).port}/${name}`;
    buildStorybook(dir, [
      { ...box, id: 'slow--fetch', name: 'Fetch', loads: [at(8000)] },
      { ...box, id: 'slow--chain', name: 'Chain', loads: [at(3000), at(3001), at(3002)] },
      { ...box, id: 'slow--polling', name: 'Polling', loads: [at(7000)], polls: true },
      { ...box, id: 'slow--image', name: 'Image', image: at(7001), polls: true },
      { ...box, id: 'slow--never', name: 'Never', loads: [at('never')] },
      { ...box, id: 'slow--image-never', name: 'Image Never', image: at('never') },
      // Not shown, so that only the snapshot asks for them: the one that never comes first, in a stylesheet with another.
      {
        ...box,
        id: 'slow--unseen',
        name: 'Unseen',
        child: `display:none;background:url(${at(1)})`,
        after: `background:url(${at('never')})}.other{background:url(${at(2)})`,
      },
      { ...box, id: 'live--polling', name: 'Live', polls: true },
      { ...box, id: 'live--events', name: 'Events', events: at('events') },
    ]);
    const args = ['--static', path.join(dir, 'storybook-static'), '--out', shots, '--no-a11y', '--concurrency', '9'];
    // Not with spawnSync: the server runs here.
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(root, 'src', 'capture.ts'), ...args], {
      timeout: 120_000,
    });
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk: Buffer) => (output += chunk.toString()));
    assert.equal(await new Promise((resolve) => child.on('close', resolve)), 0, output);
  });
  after(() => {
    server.closeAllConnections();
    server.close();
  });

  it('is captured when it has loaded, also when it polls at the same time', () => {
    for (const id of ['slow--fetch', 'slow--chain', 'slow--polling', 'slow--image']) {
      assert.deepEqual(color(id), GREEN, id);
      assert.equal(entry(id).unsettled, undefined, id);
    }
  });

  it('is captured as it is after 30 seconds, with a warning that names it', () => {
    assert.deepEqual(color('slow--never'), RED);
    for (const id of ['slow--never', 'slow--image-never']) {
      assert.ok(entry(id).file, id);
      assert.match(entry(id).unsettled ?? '', /^captured while it was still loading, after 30 seconds: http.*\/never$/, id);
      assert.match(output, new RegExp(`! ${id} \\[light\\]: captured while it was still loading`));
      assert.ok(entry(id).snapshot, id);
    }
  });

  it('is not one whose snapshot asks for a file that never comes: the snapshot goes without that one, with a warning', () => {
    assert.deepEqual(color('slow--unseen'), RED);
    assert.equal(entry('slow--unseen').unsettled, undefined);
    assert.deepEqual(
      fs
        .readFileSync(path.join(shots, entry('slow--unseen').snapshot!), 'utf8')
        .match(/http:[^)"\\]*/g)
        ?.map((url) => path.basename(url)),
      ['never'],
    );
    assert.match(output, /! slow--unseen \[light\]: snapshot without what did not load in 10 seconds: \S*\/never$/m);
  });

  it('is not one that only polls, or listens to events', () => {
    for (const id of ['live--polling', 'live--events']) {
      assert.deepEqual(color(id), RED, id);
      assert.equal(entry(id).unsettled, undefined, id);
    }
  });
});

describe('a story that freezes or crashes its page', () => {
  it('is the only one that is not captured', { timeout: 180_000 }, async () => {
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
      timeout: 170_000,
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
                if (Number(parent) === process.pid && name.at(-1) !== 'ps') process.kill(Number(pid), 'SIGKILL');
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

describe('a story that saves something in the browser', () => {
  it('does not change the ones after it', () => {
    const dir = path.join(tmp, 'saves');
    const box = { title: 'Box', width: 100, height: 20, color: '#ff0000', saves: true };
    buildStorybook(dir, [
      { ...box, id: 'saves--one', name: 'One' },
      { ...box, id: 'saves--two', name: 'Two' },
    ]);
    const shots = path.join(dir, 'shots');
    ok(script('capture.ts', ['--static', path.join(dir, 'storybook-static'), '--out', shots, '--no-a11y', '--concurrency', '1'], dir));
    for (const { id, file } of manifestOf(shots)) assert.deepEqual(corner(path.join(shots, file ?? '')), [255, 0, 0], id);
  });
});

describe('a story taller than the window', () => {
  it('does not change how the next one is drawn', () => {
    const dir = path.join(tmp, 'tall');
    const box = { title: 'Text', width: 400, height: 20, color: '#ffffff', text: 'The quick brown fox jumps over the lazy dog' };
    buildStorybook(dir, [
      { ...box, id: 'text--before', name: 'Before' },
      { ...box, id: 'page--tall', name: 'Tall', height: 2000 },
      { ...box, id: 'text--after', name: 'After' },
      // Its root has no height: the whole page is captured.
      { ...box, id: 'page--absolute', name: 'Absolute', height: 0, text: '', child: 'position:absolute;top:0;width:9px;height:2500px' },
      { ...box, id: 'text--last', name: 'Last' },
    ]);
    const shots = path.join(dir, 'shots');
    const args = ['--static', path.join(dir, 'storybook-static'), '--out', shots, '--themes', 'light', '--no-a11y', '--concurrency', '1'];
    ok(script('capture.ts', args, dir));
    const [first, ...others] = ['before', 'after', 'last'].map((name) => readPng(path.join(shots, `text--${name}__light.png`)));
    assert.ok(readPng(path.join(shots, 'page--absolute__light.png')).height >= 2 * 2500);
    assert.deepEqual(
      others.map((other) => first?.data.equals(other.data)),
      [true, true],
    );
  });
});

describe('a story that renders outside its root', () => {
  const dir = path.join(tmp, 'portal');
  // A box in the root, and a dialog portalled to the body below it; the head recolors the dialog only.
  const story: FixtureStory = { id: 'dialog--open', title: 'UI/Dialog', name: 'Open', width: 100, height: 20, color: '#ff0000' };
  const plain: FixtureStory = { id: 'box--plain', title: 'UI/Box', name: 'Plain', width: 100, height: 20, color: '#00ff00' };
  const live: FixtureStory = { ...plain, id: 'box--live', name: 'Live' };
  const clips: FixtureStory = { ...story, id: 'dialog--clips', name: 'Clips', portalClips: 'fixed' };
  const popover: FixtureStory = { ...story, id: 'dialog--popover', name: 'Popover', portalClips: 'absolute' };
  const shots = (side: string): string => path.join(dir, `shots-${side}`);
  let report: Report;

  it('is captured with what it portalled, in the screenshot and the snapshot', () => {
    for (const [side, portal] of [
      ['base', '#0000ff'],
      ['head', '#ffaa00'],
    ] as const) {
      buildStorybook(path.join(dir, side), [
        { ...story, portal },
        { ...clips, portal },
        { ...popover, portal },
        plain,
        { ...live, liveRegion: side === 'head' },
      ]);
      ok(
        script(
          'capture.ts',
          ['--static', path.join(dir, side, 'storybook-static'), '--out', shots(side), '--themes', 'light', '--no-a11y'],
          dir,
        ),
      );
    }
    const png = readPng(path.join(shots('base'), 'dialog--open__light.png'));
    // From the top of the root to the bottom of the dialog (60 + 40px), at 2x; as wide as the root.
    assert.deepEqual([png.width, png.height], [1280 * 2, 100 * 2]);
    const at = (x: number, y: number): number[] => [...png.data.subarray((png.width * y + x) * 4, (png.width * y + x) * 4 + 3)];
    assert.deepEqual(at(0, 0), [255, 0, 0]); // the box in the root
    assert.deepEqual(at(2 * 320, 2 * 80), [0, 0, 255]); // the dialog
    const snapshot = readJson<{ html: string; w: number; h: number }>(path.join(shots('base'), 'dialog--open__light.snapshot.json'));
    assert.match(snapshot.html, /^<div id="storybook-root">.*<\/div><div><div style="position: ?fixed;[^"]*rgb\(0, 0, 255\)/s);
    assert.deepEqual([snapshot.w, snapshot.h], [1280, 100]);

    const out = path.join(dir, 'out');
    ok(script('diff.ts', ['--base', shots('base'), '--head', shots('head'), '--out', out], dir));
    report = reportOf(out);
  });

  it('is changed when only what it portalled changed', () => {
    const dialog = report.items.find((i) => i.id === 'dialog--open')!;
    assert.equal(dialog.status, 'changed');
    assert.equal(dialog.diffPixels, 80 * 40 * 4);
  });

  it('is captured whole when a 1×1 px container does not cut off the fixed or absolute box in it', () => {
    for (const { id } of [clips, popover]) {
      const png = readPng(path.join(shots('base'), `${id}__light.png`));
      assert.deepEqual([png.width, png.height], [1280 * 2, 100 * 2], id);
      assert.equal(report.items.find((i) => i.id === id)!.diffPixels, 80 * 40 * 4, id);
    }
  });

  it('leaves a story without a portal captured as before: its root alone', () => {
    const png = readPng(path.join(shots('base'), 'box--plain__light.png'));
    assert.deepEqual([png.width, png.height], [1280 * 2, 20 * 2]);
    assert.equal(report.items.find((i) => i.id === 'box--plain')!.status, 'unchanged');
  });

  it('takes no notice of a live region for screen readers, which nobody sees', () => {
    const png = readPng(path.join(shots('head'), 'box--live__light.png'));
    assert.deepEqual([png.width, png.height], [1280 * 2, 20 * 2]);
    assert.equal(report.items.find((i) => i.id === 'box--live')!.status, 'unchanged');
  });
});

describe('a story that draws outside the box of its root', () => {
  const RED = 'background:#f00;width:80px;height:80px;';
  // A 100x20 box in the root (which is as wide as the page), and the size of the screenshot in CSS pixels.
  const TIP = 'content:"";background:#f00;width:80px;height:80px;position:absolute;';
  const CASES: Record<
    string,
    { child?: string; around?: string; after?: string; portal?: string; size: [number, number]; at?: [number, number] }
  > = {
    'an absolute child': { child: `${RED}position:absolute;top:100px;left:100px`, size: [1280, 180], at: [140, 140] },
    'a fixed child': { child: `${RED}position:fixed;top:300px;left:0`, size: [1280, 380], at: [40, 340] },
    'a child wider than the page': { child: `${RED}width:1500px;height:10px`, size: [1500, 20], at: [1490, 5] },
    'a child that something hides': { child: `${RED}margin-top:40px`, around: 'overflow:hidden;height:20px', size: [1280, 20] },
    'an absolute child that its parent does not hide': {
      child: `${RED}position:absolute;top:60px`,
      around: 'overflow:hidden;height:20px',
      size: [1280, 140],
      at: [40, 100],
    },
    'a child above the page': { child: `${RED}position:absolute;top:-200px`, size: [1280, 20] },
    'a transparent child': { child: `${RED}opacity:0;position:absolute;top:60px`, size: [1280, 20] },
    'an empty layer over the page': { child: 'position:fixed;inset:0', size: [1280, 20] },
    'a clipped child': {
      child: `${RED}position:absolute;top:60px;clip-path:inset(0 round 8px)`,
      size: [1280, 140],
      at: [40, 100],
    },
    'a child clipped to a part': {
      child: `${RED}position:absolute;top:60px;clip-path:polygon(0 0, 100% 0, 50% 50%)`,
      size: [1280, 100],
      at: [40, 70],
    },
    'a child clipped to a circle': { child: `${RED}position:absolute;top:60px;clip-path:circle(50%)`, size: [1280, 140], at: [40, 100] },
    'a child clipped to nothing': { child: `${RED}position:absolute;top:60px;clip-path:inset(50%)`, size: [1280, 20] },
    'a tooltip made with after': { child: 'position:relative;height:20px', after: `${TIP}top:60px`, size: [1280, 140], at: [40, 100] },
    'an after that is moved': {
      child: 'position:absolute;left:100px;width:20px;height:20px',
      after: `${TIP}top:100%;left:50%;transform:translate(-50%, 20px)`,
      size: [1280, 120],
      at: [75, 100],
    },
    'an after in the flow': {
      child: 'position:absolute;top:60px',
      after: `${TIP}position:static;display:block`,
      size: [1280, 140],
      at: [40, 100],
    },
    'an after that its element hides': {
      child: 'position:relative;height:20px;overflow:hidden',
      after: `${TIP}top:60px`,
      size: [1280, 20],
    },
    'an after of a portal': { portal: '#0000ff', after: `${TIP}top:60px`, size: [1280, 200], at: [340, 160] },
    'an after that draws nothing': { child: 'position:relative;height:20px', after: `${TIP}top:60px;background:none`, size: [1280, 20] },
    'a live region': {
      child: 'position:absolute;top:60px;width:1px;height:1px;overflow:hidden',
      after: 'content:"Saved";background:#f00;display:block;width:80px;height:80px',
      size: [1280, 20],
    },
    'text for screen readers': { child: `${RED}position:absolute;top:60px;clip:rect(0,0,0,0)`, size: [1280, 20] },
  };
  const id = (name: string): string => `${name.replaceAll(' ', '-')}--story`;

  it('is captured with that, and with nothing that cannot be seen', () => {
    const dir = path.join(tmp, 'outside');
    const box = { title: 'Outside', width: 100, height: 20, color: '#0000ff' };
    buildStorybook(
      dir,
      Object.entries(CASES).map(([name, { child, around, portal, after: pseudo }]) => ({
        ...box,
        id: id(name),
        name,
        child,
        around,
        portal,
        after: pseudo,
      })),
    );
    const shots = path.join(dir, 'shots');
    ok(script('capture.ts', ['--static', path.join(dir, 'storybook-static'), '--out', shots, '--themes', 'light', '--no-a11y'], dir));
    for (const [name, { size, at }] of Object.entries(CASES)) {
      const png = readPng(path.join(shots, `${id(name)}__light.png`));
      assert.deepEqual([png.width / 2, png.height / 2], size, name);
      const snapshot = readJson<{ w: number; h: number }>(path.join(shots, `${id(name)}__light.snapshot.json`));
      assert.deepEqual([snapshot.w, snapshot.h], size, name);
      if (!at) continue;
      const first = (png.width * at[1] * 2 + at[0] * 2) * 4;
      assert.deepEqual([...png.data.subarray(first, first + 3)], [255, 0, 0], name);
    }
  });
});

describe('a capture that is stopped', () => {
  const dir = path.join(tmp, 'stopped');
  const hasPicture = (shots: string): boolean => fs.existsSync(shots) && fs.readdirSync(shots).some((f) => f.endsWith('.png'));
  before(() => {
    const box = { title: 'Box', width: 100, height: 20, color: '#0000ff' };
    buildStorybook(
      dir,
      Array.from({ length: 60 }, (_, n) => ({ ...box, id: `box--${n}`, name: `Box ${n}` })),
    );
  });

  it('ends without an error for each story that is left', async () => {
    const shots = path.join(dir, 'shots');
    const args = [path.join(root, 'src', 'capture.ts'), '--static', path.join(dir, 'storybook-static'), '--out', shots];
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', ...args]);
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk: Buffer) => (output += chunk.toString()));
    const exited = new Promise<number | null>((resolve) => child.on('close', resolve));
    while (child.exitCode === null && !hasPicture(shots)) await sleep(20);
    child.kill('SIGINT');
    assert.equal(await exited, 130, output);
    assert.equal(output, '');
    assert.ok(!fs.existsSync(path.join(shots, 'manifest.json')));
  });

  it('ends, with its browser, when the process that started it was killed', async () => {
    const shots = path.join(dir, 'shots-alone');
    const args = [path.join(root, 'src', 'capture.ts'), '--static', path.join(dir, 'storybook-static'), '--out', shots];
    // As the CLI starts it: in a process group of its own.
    const start = `require('node:child_process').spawn(process.execPath, ${JSON.stringify(args)}, { detached: true, stdio: 'ignore' })`;
    const parent = spawn(process.execPath, ['-e', start]);
    while (parent.exitCode === null && !hasPicture(shots)) await sleep(20);
    const started = descendants(parent.pid!);
    assert.ok(started.length > 1, 'no capture with a browser');
    parent.kill('SIGKILL');
    while (started.some(isRunning)) await sleep(20);
    assert.ok(!fs.existsSync(path.join(shots, 'manifest.json')), 'it went on until the last story');
  });

  it('removes the profile of a browser that is only starting', async () => {
    const dir = path.join(tmp, 'starting');
    buildStorybook(dir, [{ id: 'box--one', title: 'Box', name: 'One', width: 100, height: 20, color: '#0000ff' }]);
    const temp = path.join(dir, 'temp'); // where Playwright makes the profile, before it starts the browser
    fs.mkdirSync(temp);
    const profiles = (): string[] => fs.readdirSync(temp).filter((f) => f.startsWith('playwright_'));
    const args = ['--static', path.join(dir, 'storybook-static'), '--out', path.join(dir, 'shots')];
    const child = spawn(process.execPath, [path.join(root, 'src', 'capture.ts'), ...args], {
      env: { ...process.env, TMPDIR: temp, NODE_OPTIONS: '--disable-warning=ExperimentalWarning' },
    });
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk: Buffer) => (output += chunk.toString()));
    const exited = new Promise<number | null>((resolve) => child.on('close', resolve));
    while (child.exitCode === null && !profiles().length) await sleep(5);
    child.kill('SIGTERM');
    assert.equal(await exited, 143, output);
    assert.equal(output, '');
    assert.deepEqual(profiles(), []);
  });
});
