// merge-reports.ts: what the capture jobs of a workflow run left becomes one report, or no report at all.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, it } from 'node:test';

import { parseReport } from '../src/report-check.ts';
import type { Report, ReportItem } from '../src/report.ts';
import { item, reportOf } from './evaluate.ts';
import { ok, readJson, script, tempDir, type Result } from './helpers.ts';

const tmp = tempDir('storydiff-merge-');
let work: string;
beforeEach(() => {
  work = fs.mkdtempSync(path.join(tmp, 'job-'));
});
const at = (...names: string[]): string => path.join(work, '.storydiff', ...names);

/** What a capture job left, where GitHub puts it: into a folder with the artifact's name, or right into the folder when it is alone. */
function part(folder: string, report: Partial<Report> & { items?: ReportItem[] }): void {
  const items = report.items ?? [item({})];
  fs.mkdirSync(at('parts', folder), { recursive: true });
  for (const { images, snapshots } of items)
    for (const file of [...Object.values(images ?? {}), ...Object.values(snapshots ?? {})])
      if (/^[\w.-]+$/.test(file)) fs.writeFileSync(at('parts', folder, file), `${folder} ${file}`);
  fs.writeFileSync(at('parts', folder, 'report.json'), JSON.stringify({ platform: 'web', ...reportOf(items), ...report }));
}
const merge = (needs: Record<string, string> | string = { capture: 'success' }): Result =>
  script('merge-reports.ts', [], work, {
    NEEDS:
      typeof needs === 'string'
        ? needs
        : JSON.stringify(Object.fromEntries(Object.entries(needs).map(([job, result]) => [job, { result, outputs: {} }]))),
  });
const merged = (): Report => {
  parseReport(fs.readFileSync(at('out', 'report.json'), 'utf8')); // what evaluate.ts does with it
  return readJson<Report>(at('out', 'report.json'));
};
const refuses = (why: RegExp, needs?: Parameters<typeof merge>[0]): void => {
  const r = merge(needs);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stderr, why);
  assert.throws(() => parseReport(fs.readFileSync(at('out', 'report.json'), 'utf8')), 'a review can take what is left');
};

describe('merge-reports.ts', () => {
  it('joins stories with the same names, each with its platform and its own images', () => {
    const phone = { name: 'iPhone 17', os: 'iOS 27.2', udid: 'x', scale: 3 };
    const failed = { id: 'a--b', title: 'A', name: 'B', theme: 'light', key: 'a--b__light', side: 'head' as const, error: 'threw' };
    const snapshots = { after: 'ui-button--primary__light.after.snapshot.json' };
    part('storydiff-part-web-Linux-web-0-71-1', {
      items: [item({ snapshots }), item({ key: 'old', status: 'removed', images: { before: 'old.png' } })],
      a11yTotals: { stories: 1, violations: 3, new: 2 },
      changedLockfiles: ['pnpm-lock.yaml'],
    });
    part('storydiff-part-ios-macOS-apps-0-71-1', { platform: 'ios', devices: [phone], a11yNote: 'Not checked.', errors: [failed] });
    for (const index of [1, 2])
      part(`storydiff-part-android-Linux-apps-${index}-71-1`, {
        platform: 'android',
        items: [],
        devices: [phone],
        a11yNote: 'Not checked.',
      });
    part('storydiff-part-react-native-Linux-apps-3-71-1', {
      platform: 'react-native',
      items: [],
      a11yTotals: { stories: 10, violations: 20, new: 30 },
      changedLockfiles: ['pnpm-lock.yaml', 'yarn.lock'],
    });
    ok(merge({ web: 'success', apps: 'success', docs: 'skipped' }));

    const report = merged();
    assert.deepEqual(report.totals, { changed: 2, added: 0, removed: 1, unchanged: 0 });
    assert.deepEqual(report.items.map(({ platform, id, key, title }) => [platform, id, key, title]).toSorted(), [
      ['ios', 'ios__ui-button--primary', 'ios__ui-button--primary__light', 'ios/UI/Button'],
      ['web', 'web__ui-button--primary', 'web__old', 'web/UI/Button'],
      ['web', 'web__ui-button--primary', 'web__ui-button--primary__light', 'web/UI/Button'],
    ]);
    const files = report.items.flatMap((i) => [...Object.values(i.images ?? {}), ...Object.values(i.snapshots ?? {})]);
    assert.equal(new Set(files).size, 8, 'no two stories have a file in common');
    for (const { platform, images } of report.items)
      for (const file of Object.values(images ?? {}))
        assert.match(fs.readFileSync(at('out', file), 'utf8'), new RegExp(`^storydiff-part-${platform}-`));
    assert.deepEqual(report.errors, [{ ...failed, id: 'ios__a--b', key: 'ios__a--b__light', title: 'ios/A' }]);
    assert.deepEqual(report.devices, [phone]);
    assert.deepEqual(report.a11yTotals, { stories: 11, violations: 23, new: 32 });
    assert.equal(report.a11yNote, 'android: Not checked. ios: Not checked.');
    assert.deepEqual(report.changedLockfiles, ['pnpm-lock.yaml', 'yarn.lock']);
    assert.equal(report.platform, undefined, 'it has no platform of its own');
  });

  it('takes a part that is alone, which has no folder of its own', () => {
    part('.', {});
    ok(merge());
    assert.deepEqual(
      merged().items.map((i) => [i.key, i.images]),
      [['web__ui-button--primary__light', { before: '0-b.png', after: '0-a.png', diff: '0-d.png' }]],
    );
  });

  it('takes the last part of a job that ran again', () => {
    for (const attempt of ['9', '10', '1'])
      part(`storydiff-part-web-Linux-web-0-7${attempt}-${attempt}`, { items: [item({ name: attempt })] });
    part('storydiff-part-web-Linux-web-1-75-1', { items: [item({ key: 'other', name: 'other' })] });
    ok(merge());
    assert.deepEqual(
      merged()
        .items.map((i) => i.name)
        .toSorted(),
      ['10', 'other'],
    );
  });

  it('makes no report of two jobs that left the same part', () => {
    for (const id of ['71', '72']) part(`storydiff-part-web-Linux-capture-0-${id}-1`, { items: [item({ key: id })] });
    refuses(/Two jobs left the same part, "storydiff-part-web-Linux-capture-0"/);
    part('storydiff-part-web-Linux-capture-0-73-2', {}); // one of them ran again
    refuses(/Two jobs left the same part/);
  });

  it('makes no report of two stories that it could not tell apart', () => {
    for (const index of [0, 1]) part(`storydiff-part-web-Linux-capture-${index}-7${index}-1`, {});
    refuses(/Two jobs have the story "web__ui-button--primary__light".* `titlePrefix`/);
  });

  it('reads no file but those right in the folder of a part', () => {
    fs.writeFileSync(path.join(work, 'secret.png'), 'secret');
    const folder = 'storydiff-part-web-Linux-web-0-71-1';
    const forged = '\n::error::forged.png';
    const names = [
      forged,
      '../../../secret.png',
      path.join(work, 'secret.png'),
      'link.png',
      'folder',
      '../out/report.json',
      'missing.png',
      '',
    ];
    for (const name of names) {
      for (const item_ of [item({ images: { before: 'b.png', after: name, diff: 'd.png' } }), item({ snapshots: { after: name } })]) {
        fs.rmSync(at(), { recursive: true, force: true });
        part(folder, { items: [item_] });
        for (const made of ['link.png', 'folder', 'missing.png']) fs.rmSync(at('parts', folder, made), { force: true });
        fs.symlinkSync(path.join(work, 'secret.png'), at('parts', folder, 'link.png'));
        fs.mkdirSync(at('parts', folder, 'folder'));
        fs.writeFileSync(at('parts', folder, forged), '');
        refuses(/names a file that it does not have/);
      }
    }
    // Its report can be a link too.
    fs.renameSync(at('parts', folder, 'report.json'), path.join(work, 'report.json'));
    fs.symlinkSync(path.join(work, 'report.json'), at('parts', folder, 'report.json'));
    refuses(/has no report\.json/);
  });

  it('makes no report when a job failed, or when nobody says how the jobs ended', () => {
    part('storydiff-part-web-Linux-web-0-71-1', {});
    for (const result of ['failure', 'cancelled'])
      refuses(/its stories would be missing: ios, android did not succeed/, { web: 'success', ios: result, android: result });
    for (const needs of ['', '{}'])
      refuses(/list them in the `needs` of the job, and give the action `needs: \$\{\{ toJSON\(needs\) \}\}`/, needs);
    refuses(/The input `needs`/, '["web"]');
    refuses(/The input `needs`/, { web: 'a new result' });
  });

  it('makes an empty report only when a job was skipped', () => {
    refuses(/No job of this run left screenshots\. Give the action `mode: capture`/, { web: 'success' });
    ok(merge({ changes: 'success', web: 'skipped' }));
    assert.deepEqual(merged().items, []);
  });

  it('makes no report next to that of a job without `mode: capture`', () => {
    part('storydiff-part-web-Linux-web-0-71-1', {});
    fs.mkdirSync(at('reports'));
    const saved = (report: object): void => fs.writeFileSync(at('reports', 'report.json'), JSON.stringify(report));
    const ownReport = /A job of this run made a report of its own/;
    saved({ platform: 'ios', ...reportOf([]) });
    refuses(ownReport, { web: 'success', ios: 'failure' });
    // What this job leaves replaces that report, and is all that "Re-run failed jobs" finds.
    const left = (): void => {
      fs.rmSync(at('reports'), { recursive: true, force: true });
      fs.renameSync(at('out'), at('reports'));
    };
    left();
    refuses(ownReport);
    // This job's own, of an attempt that failed for another reason, or that went well.
    fs.rmSync(at('reports'), { recursive: true });
    refuses(/web did not succeed/, { web: 'failure' });
    left();
    ok(merge());
    left();
    ok(merge());
  });
});
