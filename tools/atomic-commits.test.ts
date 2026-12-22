import assert from 'node:assert/strict';
import { test } from 'node:test';
import { area, check } from './atomic-commits.ts';

const errors = (message: string, files: string[] = ['packages/cli/src/cli.ts']) => check(message, files).errors;

test('accepts one change, named for what it is', () => {
  assert.deepEqual(errors('fix(report): keep the pressed button filled on hover'), []);
  assert.deepEqual(errors('feat(cli)!: drop the --themes flag'), []);
  assert.deepEqual(errors('chore: merge main and the fonts branch into feat/x'), []);
  assert.deepEqual(errors('fixup! fix(report): something'), []);
});

test('leaves the format to commitlint', () => {
  assert.deepEqual(errors('Update stuff'), []);
});

test('refuses a subject that describes two changes', () => {
  assert.match(errors('feat(site): a CLI page in the navigation, and icons on the footer links')[0], /more than one change/);
  assert.match(errors('fix(cli): handle signals and add a timeout flag')[0], /more than one change/);
  assert.deepEqual(errors('feat(report): drag and drop for the swipe handle'), []);
});

test('holds docs, test and ci commits to their own files', () => {
  assert.match(errors('docs: explain the review flow', ['README.md', 'packages/cli/src/cli.ts'])[0], /docs commit that also changes/);
  assert.deepEqual(errors('docs: explain the review flow', ['README.md', 'skills/storydiff/SKILL.md']), []);
  assert.match(errors('test: cover the reject dialog', ['packages/cli/test/review.test.ts', 'packages/cli/src/review.ts'])[0], /test commit/);
  assert.match(errors('ci: cache npm', ['.github/workflows/test.yml', 'packages/ui/tokens.css'])[0], /ci commit/);
});

test('notes, without refusing, a commit across several parts of the repo', () => {
  const v = check('feat(ui): load the wordmark from Google Fonts', ['packages/ui/wordmark.css', 'packages/cli/src/report/report.html', 'apps/github-pages/src/layouts/Base.astro', 'README.md', 'package-lock.json']);
  assert.deepEqual(v.errors, []);
  assert.match(v.warnings[0], /3 parts of the repo/);
  assert.equal(area('packages/cli/test/ui.test.ts'), null);
  assert.equal(area('ios/scripts/capture.ts'), 'ios');
  assert.equal(area('actions/ios/action.yml'), 'actions/ios');
});
