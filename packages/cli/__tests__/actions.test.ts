// action.yml and the sample workflow in the README: what they call, which runs cancel each other, and
// the shell steps, run with stand-ins for their commands.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { before, describe, it } from 'node:test';
import vm from 'node:vm';

import { gitIn, root, tempDir } from './helpers.ts';

const tmp = tempDir('storydiff-actions-');

const repo = path.resolve(import.meta.dirname, '../../..');
const source = fs.readFileSync(path.join(repo, 'action.yml'), 'utf8');

describe('the GitHub Action', () => {
  it('calls the actions of others by commit, which nobody can move, not by tag', () => {
    const uses = [...source.matchAll(/^\s*(?:- )?uses: (.+)$/gm)].map((m) => m[1] ?? '');
    assert.ok(uses.length > 0);
    for (const action of uses) assert.match(action, /^[\w-]+\/[\w./-]+@[0-9a-f]{40} # v\d+(\.\d+)*$/);
  });

  it('has a sample workflow where only a run with something to do can cancel a waiting one', () => {
    const comment = (body: string, more: object = {}, association = 'MEMBER', type = 'User'): object => ({
      event_name: 'issue_comment',
      event: { issue: { number: 7 }, comment: { body, user: { type }, author_association: association }, ...more },
    });
    const approval = '<details></details>\n\nstorydiff-review: 1';
    const readme = fs.readFileSync(path.join(repo, 'README.md'), 'utf8');
    const [, name, expression] = /^ *group: >-\s+([\w-]+)-\$\{\{(.+?)\}\}/ms.exec(readme) ?? [];
    assert.ok(expression, 'it has a concurrency group');
    // GitHub's expressions are close enough to JavaScript, but for a missing property, which is null there.
    const script = expression.trim().replaceAll('.', '?.');
    const contains = (all: string | string[] | undefined, part: string): boolean => (all ?? '').includes(part);
    const groupOf = (github: object): string =>
      `${name}-${vm.runInNewContext(script, { github: { ...github, run_id: 'own' }, contains, fromJSON: JSON.parse })}`;
    const shared = `${name}-7`;
    assert.equal(groupOf({ event_name: 'pull_request', event: { pull_request: { number: 7 } } }), shared);
    for (const association of ['OWNER', 'MEMBER', 'COLLABORATOR'])
      assert.equal(groupOf(comment(approval, {}, association)), shared, association);
    // Nobody else's word counts, so their run must not replace one whose does.
    for (const association of ['CONTRIBUTOR', 'FIRST_TIMER', 'FIRST_TIME_CONTRIBUTOR', 'MANNEQUIN', 'NONE'])
      assert.equal(groupOf(comment(approval, {}, association)), `${name}-own`, association);
    assert.equal(groupOf(comment('never mind', { changes: { body: { from: approval } } })), shared);
    assert.equal(groupOf(comment('thanks')), `${name}-own`);
    assert.equal(groupOf(comment('![](upload.png)', { action: 'deleted' })), `${name}-own`);
    assert.equal(groupOf(comment(`To approve: ${approval}`, {}, 'MEMBER', 'Bot')), `${name}-own`, 'the report itself');
  });

  it('runs shell scripts that bash can read', () => {
    for (const script of fs.readdirSync(path.join(root, 'src')).filter((file) => file.endsWith('.sh'))) {
      const r = spawnSync('bash', ['-n', path.join(root, 'src', script)], { encoding: 'utf8' });
      assert.equal(r.status, 0, r.stderr);
    }
  });

  /** The `run: |` block of a step. */
  const stepScript = (name: string): string => {
    const script = new RegExp(`- name: ${name}\\n.*?\\n {6}run: \\|\\n((?: {8}[^\\n]*\\n|\\n)+)`, 's').exec(source)?.[1];
    assert.ok(script, `it has the step ${name}`);
    return script;
  };

  describe('the steps that take the screenshots', () => {
    const app = path.join(fs.realpathSync(tmp), 'app');
    const git = gitIn(app);
    before(() => {
      const scripts = path.join(app, 'action', 'packages', 'cli', 'src');
      fs.mkdirSync(scripts, { recursive: true });
      fs.copyFileSync(path.join(root, 'src', 'capture.sh'), path.join(scripts, 'capture.sh'));
      fs.writeFileSync(path.join(scripts, 'cli.ts'), 'console.log([process.pid, ...process.argv.slice(2)].join(`\\n`))');
      git('init', '-q');
      git('commit', '-q', '--allow-empty', '-m', 'merge');
    });
    /** Runs the step with a CLI that only prints its options, and returns those. */
    const argsOf = (args: string, GITHUB_SHA: string, platform = 'web', folder = '.'): string[] => {
      const step = stepScript('Screenshot & diff').replace(/\$\{\{.+?\}\}/, path.join(app, 'action'));
      const inputs = { STORYDIFF_ARGS: args, STORYDIFF_PLATFORM: platform, STORYDIFF_WORKING_DIRECTORY: folder };
      const env = { ...process.env, ...inputs, STORYDIFF_BASE_SHA: 'base-of-the-event', GITHUB_SHA };
      const r = spawnSync('bash', ['-eo', 'pipefail', '-c', step], { cwd: app, encoding: 'utf8', env });
      assert.equal(r.status, 0, r.stderr);
      const [pid, ...given] = r.stdout.trimEnd().split('\n');
      assert.equal(pid, String(r.pid)); // GitHub stops this process, and no child of it
      return given;
    };

    it('runs the CLI with the options of the workflow, and its own last', () => {
      const own = (base: string, platform = 'web'): string[] =>
        `--platform ${platform} --base ${base} --out ${app}/.storydiff --no-open --no-cache --no-html`.split(' ');
      // The base that GitHub merged the pull request into, which can be newer than the one of the event.
      assert.deepEqual(argsOf('', git('rev-parse', 'HEAD').stdout.trim()), own('HEAD^1'));
      // The workflow checked out something else than that merge.
      const build = `cd "$PWD/web" && pnpm build`;
      const args = argsOf(`--build-command '${build}'\n--themes light`, 'another');
      // The CLI takes the last of two: no option of the workflow replaces one of the action.
      assert.deepEqual(args, ['--build-command', build, '--themes', 'light', ...own('base-of-the-event')]);
      // As in a terminal, $PWD is the folder of the app. The report is where the next steps look for it.
      fs.mkdirSync(path.join(app, 'apps', 'ios'), { recursive: true });
      const ios = argsOf('--base-install "cp $PWD/a.plist ."', 'another', 'ios', 'apps/ios');
      assert.deepEqual(ios, ['--base-install', `cp ${app}/apps/ios/a.plist .`, ...own('base-of-the-event', 'ios')]);
    });

    it('is given the same on an Android emulator', () => {
      const env = /^ {6}env:\n {8}STORYDIFF_ARGS: .*\n(?: {8}.*\n)+/gm;
      const [plain, emulator, ...others] = source.match(env) ?? [];
      assert.ok(plain);
      assert.equal(emulator, plain);
      assert.doesNotMatch(plain, /^ {8}(?!STORYDIFF_)/m, 'the build of the stories gets them too, in place of its own');
      assert.deepEqual(others, []);
      assert.match(source, /^ {8}script: bash "\$\{\{ github\.action_path \}\}\/packages\/cli\/src\/capture\.sh"$/m);
    });

    const steps = source.split(/^ {4}- name: /m).slice(1);
    const plain = 'Screenshot & diff';
    const emulator = 'Screenshot & diff on an Android emulator';
    const logs = 'Upload the logs of the failed capture';
    /** The steps that run on `event` when the capture ends as `end`. */
    const ran = (event: string, os: string, platform: string, end: 'success' | 'failure' | 'cancelled', mode = ''): string[] => {
      const outcomes: Record<string, { outcome: string; outputs: object }> = {};
      let state = 'success';
      return steps.flatMap((step) => {
        const [name = ''] = step.split('\n');
        const condition = /^ {6}if: (.+)$/m.exec(step)?.[1] ?? 'true';
        const isRun: unknown = vm.runInNewContext(condition.replaceAll(/\.([\w-]+)/g, '?.["$1"]'), {
          github: { event_name: event },
          runner: { os },
          inputs: { platform, mode },
          steps: outcomes,
          contains: (all: string[], part: string) => all.includes(part),
          fromJSON: JSON.parse,
          success: () => state === 'success',
          failure: () => state === 'failure',
          cancelled: () => state === 'cancelled',
        });
        // As on GitHub, where a step that does not ask how the job goes runs only while it goes well.
        const willRun = Boolean(isRun) && (state === 'success' || /(success|failure|cancelled)\(\)/.test(condition));
        const id = /^ {6}id: (.+)$/m.exec(step)?.[1];
        const output = willRun ? 'some' : '';
        if (id) outcomes[id] = { outcome: willRun ? 'success' : 'skipped', outputs: { 'artifact-url': output, 'head-sha': output } };
        if (willRun && (name.startsWith(plain) || name === 'Join the parts')) state = end;
        return willRun ? [name] : [];
      });
    };

    it('are one for each platform and runner, with its logs when it did not end well', () => {
      const jobs: [event: string, os: string, platform: string, capture?: string][] = [
        ['pull_request', 'Linux', 'web', plain],
        ['pull_request', 'macOS', 'ios', plain],
        ['pull_request', 'Linux', 'android', emulator],
        ['pull_request', 'macOS', 'android', plain],
        ['pull_request', 'Linux', 'react-native', emulator],
        ['pull_request', 'macOS', 'react-native', plain],
        ['issue_comment', 'Linux', 'web'],
        ['issue_comment', 'Linux', 'android'],
      ];
      for (const [event, os, platform, capture] of jobs) {
        const job = `${platform} on ${os}, ${event}`;
        const took = ran(event, os, platform, 'success');
        assert.deepEqual(
          took.filter((name) => name.startsWith(plain)),
          capture ? [capture] : [],
          job,
        );
        assert.ok(!took.includes(logs), job);
        for (const end of ['failure', 'cancelled'] as const)
          assert.equal(ran(event, os, platform, end).includes(logs), Boolean(capture) && platform !== 'web', `${job}: ${end}`);
      }
      // Two jobs of one platform keep both of theirs.
      assert.match(source, /^ {8}name: storydiff-logs-.*github\.job \}\}-\$\{\{ strategy\.job-index \}\}$/m);
      // They are where the CLI is told to work.
      const args = argsOf('', 'another');
      const work = path.relative(app, args[args.indexOf('--out') + 1] ?? '');
      const uploaded = /^ {8}path: \|\n((?: {10}.+\n)+)/m.exec(steps.find((step) => step.startsWith(logs)) ?? '')?.[1];
      assert.deepEqual(uploaded?.trim().split(/\s+/), [`${work}/head`, `${work}/base`]);
    });

    it('leave their part in one job, for the report that another job makes', () => {
      const capture = ran('pull_request', 'Linux', 'web', 'success', 'capture');
      assert.deepEqual(capture, ['Install screenshot deps', plain, 'Save the part of this job']);
      // Two jobs must not have one name, and merge-reports.ts takes the last attempt of a job by the end of it.
      assert.match(
        source,
        /^ {8}name: storydiff-part-.*github\.job \}\}-.*strategy\.job-index \}\}-\$\{\{ job\.check_run_id \}\}-\$\{\{ github\.run_attempt \}\}$/m,
      );
      /** What a step is given in `with` or `env`. */
      const given = (name: string): Record<string, string> => {
        const step = steps.find((text) => text.startsWith(`${name}\n`)) ?? '';
        return Object.fromEntries([...step.matchAll(/^ {8}([\w-]+): (.+)$/gm)].map(([, key = '', value = '']) => [key, value]));
      };
      // Where merge-reports.ts looks for the parts, and for a report that a job without `mode: capture` saved.
      const { path: left, 'if-no-files-found': without } = given('Save the part of this job');
      assert.deepEqual([left, without], ['.storydiff/out', 'error']);
      assert.deepEqual(given('Download the parts'), { pattern: 'storydiff-part-*', path: '.storydiff/parts' });
      const saved = given('Save report for approval checks');
      assert.equal(saved.overwrite, 'true');
      assert.deepEqual(given('Look for another report'), { pattern: saved.name, path: '.storydiff/reports' });
      assert.equal(given('Join the parts').NEEDS, '${{ inputs.needs }}');
      const join = ['Remove what an older run left', 'Download the parts', 'Look for another report', 'Join the parts'];
      const report = ran('pull_request', 'Linux', 'android', 'success', 'report');
      const alone = ran('pull_request', 'Linux', 'web', 'success');
      assert.deepEqual(
        report,
        alone.flatMap((name) => (name === plain ? join : [name])),
        'the rest is as in one job',
      );
      // A review must find no report of another job then, and no status may stay.
      const last = ['Save report for approval checks', 'Mark check as failed'];
      for (const end of ['failure', 'cancelled'] as const) {
        assert.deepEqual(ran('pull_request', 'Linux', 'web', end, 'report'), [
          ...report.slice(0, report.indexOf('Join the parts') + 1),
          ...last,
        ]);
        assert.deepEqual(ran('pull_request', 'Linux', 'web', end).slice(-1), last.slice(-1));
        assert.ok(!ran('pull_request', 'Linux', 'web', end).includes('Save report for approval checks'));
      }
      // It can write nothing, and has nothing to say to a review.
      for (const end of ['failure', 'cancelled'] as const)
        assert.deepEqual(ran('pull_request', 'macOS', 'ios', end, 'capture'), ['Install screenshot deps', plain, logs]);
      assert.deepEqual(ran('issue_comment', 'Linux', 'web', 'success', 'capture'), []);
      assert.deepEqual(ran('issue_comment', 'Linux', 'web', 'success', 'report'), ran('issue_comment', 'Linux', 'web', 'success'));
      for (const mode of ['', 'capture', 'report', 'merge'])
        assert.equal(ran('pull_request', 'Linux', 'web', 'success', mode)[0] === 'Check the mode', mode === 'merge', mode);
    });

    it('find the packages that the platform needs', () => {
      for (const [platform, isNative] of Object.entries({ web: false, ios: true, android: true, 'react-native': true })) {
        const step = stepScript('Install screenshot deps').replace(/\$\{\{.+?\}\}/, repo);
        for (const MODE of ['', 'report']) {
          const env = { ...process.env, PLATFORM: platform, MODE };
          const r = spawnSync('bash', ['-eo', 'pipefail', '-c', `bash() { echo "$*"; }\n${step}`], { encoding: 'utf8', env });
          assert.equal(r.status, 0, r.stderr);
          assert.match(r.stdout, /--filter storydiff-cli\b/, platform);
          // What the capture scripts of the apps import.
          assert.equal(/--filter @storydiff\/native-core --filter storydiff-monorepo\b/.test(r.stdout), isNative, platform);
          assert.equal(r.stdout.includes('install-chromium.sh'), !isNative && !MODE, `${platform} ${MODE}`);
        }
      }
    });

    it('leaves nothing of an older run, which the next steps would take for this one', () => {
      const report = path.join(app, '.storydiff', 'out', 'report.json');
      fs.mkdirSync(path.dirname(report), { recursive: true });
      fs.writeFileSync(report, '{}');
      argsOf('--help', 'another');
      assert.ok(!fs.existsSync(path.dirname(report)));
    });
  });

  /** What GitHub says of the run that made the report of the pull request. */
  const OUR_RUN = {
    event: 'pull_request',
    head_sha: 'abc',
    path: '.github/workflows/storydiff.yml',
    repository: { id: 1 },
    head_repository: { id: 1 },
  };

  /**
   * Runs the "Re-evaluate approvals" step with stand-ins for gh, unzip, node and bash, then what the action
   * does after it, and returns the scripts they called with node and bash.
   */
  const reEvaluate = (env: {
    AUTHOR_ASSOCIATION: string;
    PERMISSION: string;
    ARTIFACT?: string;
    HAS_STATUS?: string;
    RUN?: string;
    FAILS?: 'list' | 'status' | 'run' | 'zip' | 'unzip' | 'install';
    HTML?: string;
    IS_NEW?: string;
  }): string[] => {
    const dir = fs.mkdtempSync(path.join(tmp, 're-evaluate-'));
    const bin = path.join(dir, 'bin');
    fs.mkdirSync(bin);
    const stub = (name: string, body: string): void => fs.writeFileSync(path.join(bin, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
    stub(
      'gh',
      `case "$2" in
        */permission) echo "$PERMISSION"; [ -n "$PERMISSION" ] ;;
        */pulls/7) printf 'abc\\t1\\t1\\n' ;;
        */runs/6/artifacts\\?*) echo "$HTML" ;;
        */artifacts\\?*) echo "$ARTIFACT"; [ "$FAILS" != list ] ;;
        */runs/6) jq -r "$4" <<< "$RUN" && [ "$FAILS" != run ] ;;
        */commits/abc/status*) echo "$HAS_STATUS"; [ "$FAILS" != status ] ;;
        */77/zip) echo html ;;
        */zip) echo zip; [ "$FAILS" != zip ] ;;
        *) echo "unexpected: $2" >&2; exit 1 ;;
      esac`,
    );
    stub('unzip', `echo '{}'; [ "$FAILS" != unzip ]`);
    stub(
      'node',
      `script="$1"; shift; echo "node \${script##*/}\${STATUS_TOKEN:+ with a token}\${HEAD_SHA:+ for $HEAD_SHA} $*\${STORYDIFF_KEEP_STATUS:+(status kept)}\${HTML_REPORT_URL:+(new report)}"
      if [ "$1" = --start ]; then echo changed > report.json; if [ -n "$IS_NEW" ]; then echo '{}' > review-data.json; fi; fi`,
    );
    stub('bash', 'echo "bash ${1##*/}${GH_TOKEN:+ with a token}${GITHUB_TOKEN:+ with a token}"; [ "$FAILS" != install ]');
    const outputs = path.join(dir, 'outputs');
    fs.writeFileSync(outputs, '');
    const runStep = (name: string, more: Record<string, string> = {}): string[] => {
      const step = stepScript(name).replaceAll(/\$\{\{.+?\}\}/g, '/action');
      // As GitHub starts bash. With -c, bash can become the last command, and then no trap runs.
      fs.writeFileSync(path.join(dir, 'step.sh'), step);
      const res = spawnSync('/bin/bash', ['--noprofile', '--norc', '-eo', 'pipefail', 'step.sh'], {
        cwd: dir,
        encoding: 'utf8',
        env: {
          PATH: `${bin}:${process.env.PATH}`,
          GITHUB_REPOSITORY: 'o/r',
          GITHUB_WORKFLOW_REF: 'o/r/.github/workflows/storydiff.yml@refs/heads/main',
          GH_TOKEN: 'token',
          GITHUB_TOKEN: 'token',
          GITHUB_OUTPUT: outputs,
          PR_NUMBER: '7',
          SENDER: 'someone',
          ARTIFACT: '5 6',
          FAILS: '',
          RUN: JSON.stringify(OUR_RUN),
          ...env,
          ...more,
        },
      });
      assert.equal(res.status, env.FAILS ? 1 : 0, res.stderr);
      return res.stdout.split('\n').filter((line) => /^(node|bash) /.test(line));
    };
    const calls = runStep('Re-evaluate approvals');
    const output = (name: string): string => new RegExp(`^${name}=(.*)$`, 'm').exec(fs.readFileSync(outputs, 'utf8'))?.[1] ?? '';
    if (!output('head-sha')) return calls;
    const HTML_REPORT_URL = output('rebuilt') && 'https://github.com/o/r/actions/runs/8/artifacts/9';
    calls.push(
      ...runStep('Update comment & status', {
        HEAD_SHA: output('head-sha'),
        STORYDIFF_KEEP_STATUS: output('keep-status'),
        HTML_REPORT_URL,
      }),
    );
    const saved = fs.readFileSync(path.join(dir, '.storydiff/out/report.json'), 'utf8').trim();
    assert.equal(saved, HTML_REPORT_URL ? 'changed' : '{}', 'the build it names is the one that is there');
    return calls;
  };

  it('re-evaluates for everyone whose comment can cancel a waiting run, and for who may approve', () => {
    const evaluated = [
      'node status.ts with a token for abc pending Checking the approvals…',
      'bash install.sh',
      'node evaluate.ts for abc ',
    ];
    for (const AUTHOR_ASSOCIATION of ['OWNER', 'MEMBER', 'COLLABORATOR'])
      assert.deepEqual(reEvaluate({ AUTHOR_ASSOCIATION, PERMISSION: 'read' }), evaluated, AUTHOR_ASSOCIATION);
    assert.deepEqual(reEvaluate({ AUTHOR_ASSOCIATION: 'NONE', PERMISSION: 'write' }), evaluated);
    // GitHub does not say what access they have: evaluate.ts asks again, and sets an error when it gets no answer.
    assert.deepEqual(reEvaluate({ AUTHOR_ASSOCIATION: 'CONTRIBUTOR', PERMISSION: '' }), evaluated, 'unknown access');
    // The comment shows their review, but their run is outside the group: it sets no status.
    const shown = ['bash install.sh', 'node evaluate.ts for abc (status kept)'];
    assert.deepEqual(reEvaluate({ AUTHOR_ASSOCIATION: 'NONE', PERMISSION: 'read' }), shown);
  });

  it('puts a new review into the HTML report, and only a new one', () => {
    const comment = { AUTHOR_ASSOCIATION: 'MEMBER', PERMISSION: 'write' };
    const ready = ['node status.ts with a token for abc pending Checking the approvals…', 'bash install.sh'];
    const start = 'node evaluate.ts for abc --start';
    const evaluate = 'node evaluate.ts for abc ';
    assert.deepEqual(reEvaluate({ ...comment, HTML: '77', IS_NEW: '1' }), [
      ...ready,
      start,
      'node review-slot.ts for abc --report storydiff-report.html --data review-data.json',
      `${evaluate}(new report)`,
    ]);
    assert.deepEqual(reEvaluate({ ...comment, HTML: '77' }), [...ready, start, evaluate]);
    assert.deepEqual(reEvaluate({ ...comment, HTML: '' }), [...ready, evaluate], 'the HTML report has expired');
    // Anyone can write a review, and each copy is a whole report.
    assert.deepEqual(reEvaluate({ AUTHOR_ASSOCIATION: 'NONE', PERMISSION: 'read', HTML: '77', IS_NEW: '1' }), [
      'bash install.sh',
      'node evaluate.ts for abc (status kept)',
    ]);
  });

  it('sets an error status when the packages for the approval check cannot be installed', () => {
    const [, install, status, ...others] = reEvaluate({ AUTHOR_ASSOCIATION: 'MEMBER', PERMISSION: 'write', FAILS: 'install' });
    assert.equal(install, 'bash install.sh');
    assert.match(status ?? '', /^node status\.ts with a token for abc error Cannot check the approvals/);
    assert.deepEqual(others, []);
  });

  it('leaves no green status when GitHub does not answer', () => {
    const reasons = {
      list: '',
      run: ': GitHub did not answer',
      zip: ': downloading the report failed',
      unzip: ': downloading the report failed',
    };
    for (const FAILS of ['list', 'run', 'zip', 'unzip'] as const) {
      // Pending before the download: GitHub can also stop the job there, and then nothing sets an error.
      const pending = ['zip', 'unzip'].includes(FAILS) ? ['node status.ts with a token for abc pending Checking the approvals…'] : [];
      assert.deepEqual(
        reEvaluate({ AUTHOR_ASSOCIATION: 'MEMBER', PERMISSION: 'write', FAILS }),
        [...pending, `node status.ts with a token for abc error Cannot check the approvals${reasons[FAILS]}. Re-run the job.`],
        FAILS,
      );
      // The run of someone whose word does not count sets no status, not this one either.
      assert.deepEqual(reEvaluate({ AUTHOR_ASSOCIATION: 'NONE', PERMISSION: 'read', FAILS }), [], FAILS);
    }
  });

  it('ignores a report that another run has uploaded under the same name', () => {
    const wrong = [{ event: 'push' }, { head_sha: 'def' }, { path: 'x.yml' }, { repository: { id: 2 } }, { head_repository: { id: 2 } }];
    for (const part of wrong) {
      const RUN = JSON.stringify({ ...OUR_RUN, ...part });
      const calls = reEvaluate({ AUTHOR_ASSOCIATION: 'MEMBER', PERMISSION: 'write', HAS_STATUS: 'true', RUN });
      assert.deepEqual(calls, [], JSON.stringify(part));
    }
  });

  it('gives a commit whose waiting run a comment replaced an error status, and keeps any other status', () => {
    const comment = { AUTHOR_ASSOCIATION: 'MEMBER', PERMISSION: 'write', ARTIFACT: '' };
    const [call, ...others] = reEvaluate({ ...comment, HAS_STATUS: 'false' });
    assert.match(call ?? '', /^node status\.ts with a token for abc error No report for this commit/);
    assert.deepEqual(others, []);
    assert.deepEqual(reEvaluate({ ...comment, HAS_STATUS: 'true' }), []);
    const unknown = ['node status.ts with a token for abc error Cannot check the approvals. Re-run the job.'];
    assert.deepEqual(reEvaluate({ ...comment, FAILS: 'status' }), unknown, 'GitHub does not say whether it has one');
  });
});
