import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, it } from 'node:test';

import { parseOptions } from '../src/options.ts';
import { ok, readJson, root, script } from './helpers.ts';

describe('the command line', () => {
  it('takes =true and =false for a flag, and nothing else', () => {
    assert.deepEqual(parseOptions(['--json', '--review=true', '--fail-on-changes=false']).args, { json: true, review: true });
    assert.deepEqual(parseOptions(['--json', '--json=false']).args, {}, 'the last one counts');
    assert.throws(() => parseOptions(['--json=0']), /--json is on or off/);
  });

  it('never takes another option for a value', () => {
    assert.throws(() => parseOptions(['--out', '--fail-on-changes']), /--out needs a value, and is followed by --fail-on-changes/);
    assert.throws(() => parseOptions(['main', '--out']), /--out needs a value/);
    assert.throws(() => parseOptions(['--out=']), /--out needs a value/);
    assert.deepEqual(parseOptions(['--out=--odd', '--ignore-story-names', '', '--base-install=a=b']).args, {
      out: '--odd',
      'ignore-story-names': '',
      'base-install': 'a=b',
    });
  });

  it('takes --device several times, as it takes several names', () => {
    assert.equal(parseOptions(['--device', 'iPhone 17', '--device=iPhone 16']).args.device, 'iPhone 17,iPhone 16');
  });

  it('takes one ref, from the argument or from --base', () => {
    assert.equal(parseOptions(['--no-open', 'main']).ref, 'main');
    assert.equal(parseOptions(['--base', 'main']).ref, 'main');
    assert.equal(parseOptions(['main', '--base', 'main']).ref, 'main');
    assert.equal(parseOptions([]).ref, undefined);
    assert.throws(() => parseOptions(['HEAD', '--base', 'main']), /expected one branch, got: HEAD --base main/);
    assert.throws(() => parseOptions(['HEAD', 'main']), /expected one branch, got: HEAD main/);
  });

  it('refuses a time that no timer can wait', () => {
    assert.equal(parseOptions(['--review', '--timeout', '35791']).args.timeout, '35791');
    assert.throws(() => parseOptions(['--review', '--timeout', '35792']), /--timeout can be 35791 minutes at most/);
    assert.throws(() => parseOptions(['--review', '--timeout', 'soon']), /--timeout needs a number/);
  });

  it('takes the size of the cache as a number', () => {
    assert.equal(parseOptions(['--cache-limit', '0.5']).args['cache-limit'], '0.5');
    assert.throws(() => parseOptions(['--cache-limit', '1GB']), /--cache-limit needs a number/);
  });

  it('refuses what only --review uses without it', () => {
    for (const option of ['--port=65535', '--timeout=5', '--no-focus']) {
      const [name = ''] = option.split('=');
      assert.ok(name.slice(2) in parseOptions([option, '--review']).args);
      for (const args of [[], ['--review=false']])
        assert.throws(() => parseOptions([option, ...args]), new RegExp(`${name} only applies to --review\\.`));
    }
    assert.deepEqual(parseOptions(['--no-focus=false']).args, {});
  });

  it('refuses --fail-on-changes with --review, whose exit code says if the changes were approved', () => {
    assert.throws(() => parseOptions(['--review', '--fail-on-changes']), /^Error: --review and --fail-on-changes cannot be used together/);
    assert.deepEqual(parseOptions(['--review', '--fail-on-changes=false']).args, { review: true });
  });

  it('refuses --no-html with --review, which shows the HTML report', () => {
    assert.throws(() => parseOptions(['--review', '--no-html']), /--review shows the HTML report/);
  });

  it('prints the version of the package', () => {
    const { version } = readJson<{ version: string }>(path.join(root, 'package.json'));
    assert.equal(ok(script('cli.ts', ['--version'], root)).stdout, `${version}\n`);
  });
});
