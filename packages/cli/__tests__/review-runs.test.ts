/* oxlint-disable typescript/no-unsafe-type-assertion */
// A review waits for minutes, and the repository does not stand still meanwhile: another review can
// run, and Storybook can be built again. Neither may change what an open review shows.
//
//   npm test
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

import * as Effect from 'effect/Effect';
import type { Page } from 'playwright';

import { resetFolder } from '../src/work-folder.ts';
import { HEAD, ok, root, run, tempDir, type FixtureStory } from './helpers.ts';
import { reviewSession } from './review-session.ts';

type Json = { report: string; reportJson: string; changes: { key: string; images: Record<string, string | undefined> }[] };

describe('a review next to other work in the repository', () => {
  const session = reviewSession(tempDir('storydiff-review-runs-'));
  const { app, sync, start } = session;
  let page: Page;
  const reviews = path.join(app, '.storydiff', 'reviews');
  /** The folders with what a run is working with, its copies of the builds too. */
  const runFolders = (): string[] => fs.readdirSync(path.join(app, '.storydiff')).filter((name) => name.startsWith('run-'));
  const write = (stories: FixtureStory[]): void => fs.writeFileSync(path.join(app, 'stories.json'), JSON.stringify(stories, null, 2));
  /** Button › Primary in a colour of its own. */
  const withButton = (color: string): FixtureStory[] => HEAD.map((s) => (s.id === 'button--primary' ? { ...s, color } : s));
  const jsonOf = (cli: { out(): string }): Json => JSON.parse(cli.out()) as Json;

  before(async () => {
    ({ page } = await session.setUp());
  });
  after(session.tearDown);

  it('keeps its pictures and report apart from another review, and from a plain run', async () => {
    ok(sync());
    const plain = path.join(app, '.storydiff', 'out', 'report.json');
    const before = fs.readFileSync(plain, 'utf8');
    write(withButton('rgb(0, 200, 0)'));
    const a = await start('--review', '--json');
    write(withButton('rgb(200, 0, 200)').filter((s) => s.id !== 'card--default'));
    const b = await start('--review', '--json');
    for (const cli of [a, b]) {
      cli.child.kill('SIGTERM');
      await cli.exited;
    }
    const [ofA, ofB] = [jsonOf(a), jsonOf(b)];
    assert.notEqual(ofA.report, ofB.report);
    assert.ok(ofA.report.startsWith(fs.realpathSync(reviews) + path.sep), ofA.report);
    assert.ok(a.err().includes(ofA.report), 'the terminal says where the report is');
    assert.equal(fs.existsSync(ofA.report) && fs.existsSync(ofA.reportJson), true);
    const files = ofA.changes.flatMap(({ images }) => Object.values(images).filter((f) => f !== undefined));
    assert.ok(files.length > 0 && files.every((f) => fs.existsSync(f)), 'every picture it names is there');
    const button = (json: Json): Buffer => fs.readFileSync(json.changes.find((c) => c.key === 'button--primary__dark')!.images.after!);
    assert.equal(button(ofA).equals(button(ofB)), false, 'each kept its own');
    assert.equal(fs.readFileSync(plain, 'utf8'), before, 'the report of the plain run is untouched');
  });

  it('removes the folders of old reviews, but none of a review still running', async () => {
    // Another process can have the id of a review that has ended. No process has the ids below.
    fs.rmSync(reviews, { recursive: true });
    const old = [
      '2026-01-01T00-00-00-4194305',
      '2026-01-02T00-00-00-4194305',
      '2026-01-03T00-00-00-4194305',
      '2026-01-04T00-00-00-4194305',
    ];
    const running = `2025-12-31T00-00-00-${process.pid}`;
    for (const name of [...old, running]) Effect.runSync(resetFolder(path.join(reviews, name)));
    for (const name of ['mine', '2025-01-01T00-00-00-4194305']) fs.mkdirSync(path.join(reviews, name));
    const cli = await start('--review');
    cli.child.kill('SIGTERM');
    await cli.exited;
    const left = fs.readdirSync(reviews);
    assert.deepEqual(
      old.filter((name) => left.includes(name)),
      old.slice(1),
      'the newest three stay',
    );
    assert.ok(left.includes(running));
    assert.ok(left.includes('mine') && left.includes('2025-01-01T00-00-00-4194305'), 'storydiff did not make them');
    assert.equal(left.length, 7, 'those three, the review just run, the running one and the other folders');
  });

  it('leaves no folder behind when there is nothing in it to read', () => {
    const before = fs.readdirSync(reviews);
    const r = run(process.execPath, [path.join(root, 'src', 'cli.ts'), 'HEAD', '--review', '--build-command', 'exit 1'], app);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /The Storybook build failed/);
    assert.deepEqual(fs.readdirSync(reviews), before);
    assert.deepEqual(runFolders(), []);
  });

  it('shows the live stories of the build it took the pictures of, not of a later one', async () => {
    // The static folder can be a link to where the build really is.
    const built = path.join(app, 'storybook-static');
    fs.renameSync(built, path.join(app, 'build-output'));
    fs.symlinkSync('build-output', built);
    write(withButton('rgb(0, 200, 0)'));
    const cli = await start('--review');
    write(withButton('rgb(200, 0, 200)'));
    ok(run(process.execPath, ['build.ts'], app));
    await session.openAt(cli.url, 'button--primary__dark');
    if ((await page.locator('iframe.layer-after.live').count()) === 0) await page.keyboard.press('l');
    const story = page.frameLocator('iframe.layer-after.live').locator('#storybook-root > *').first();
    assert.equal(await story.evaluate((el) => getComputedStyle(el).backgroundColor), 'rgb(0, 200, 0)');
    assert.equal(runFolders().length, 1);
    cli.child.kill('SIGTERM');
    await cli.exited;
    assert.deepEqual(runFolders(), [], 'the copies go with the review');
  });

  it('keeps showing the base when another run takes its screenshots again', async () => {
    const cli = await start('--review');
    const html = await (await fetch(cli.url)).text();
    const base = /"live":\{"head":"[^"]+","base":"([^"]+)"\}/.exec(html)![1];
    const status = async (): Promise<number> => (await fetch(`${base}/iframe.html`)).status;
    assert.equal(await status(), 200);
    ok(sync('--no-cache'));
    assert.equal(await status(), 200);
    cli.child.kill('SIGTERM');
    await cli.exited;
  });
});
