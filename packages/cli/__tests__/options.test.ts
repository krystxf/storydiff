import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, it } from 'node:test';

import { readJson } from '../src/lib.ts';
import { parseOptions } from '../src/options.ts';
import { ok, root, script } from './helpers.ts';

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

  it('takes one ref, from the argument or from --base', () => {
    assert.equal(parseOptions(['--no-open', 'main']).ref, 'main');
    assert.equal(parseOptions(['--base', 'main']).ref, 'main');
    assert.equal(parseOptions(['main', '--base', 'main']).ref, 'main');
    assert.equal(parseOptions([]).ref, undefined);
    assert.throws(() => parseOptions(['HEAD', '--base', 'main']), /expected one branch, got: HEAD --base main/);
    assert.throws(() => parseOptions(['HEAD', 'main']), /expected one branch, got: HEAD main/);
  });

  it('refuses a time that no timer can wait', () => {
    assert.equal(parseOptions(['--timeout', '35791']).args.timeout, '35791');
    assert.throws(() => parseOptions(['--timeout', '35792']), /--timeout can be 35791 minutes at most/);
    assert.throws(() => parseOptions(['--timeout', 'soon']), /--timeout needs a number/);
  });

  it('refuses a port without --review, which is what serves on it', () => {
    assert.equal(parseOptions(['--port', '65535', '--review']).args.port, '65535');
    for (const args of [[], ['--review=false']])
      assert.throws(() => parseOptions(['--port', '65535', ...args]), /--port only applies to --review\./);
  });

  it('says where approvals are kept', () => {
    const help = ok(script('cli.ts', ['--help'], root)).stdout.replace(/\s+/g, ' ');
    assert.match(help, /Approvals are saved in a folder of your own/);
    assert.doesNotMatch(help, /temp folder/);
  });

  it('prints the version of the package', () => {
    const { version } = readJson<{ version: string }>(path.join(root, 'package.json'));
    assert.equal(ok(script('cli.ts', ['--version'], root)).stdout, `${version}\n`);
  });
});
