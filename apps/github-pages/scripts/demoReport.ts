// Builds the sample report shown on the home page: the real scripts of packages/cli, run on the
// React Storybook in packages/cli/__tests__/react, once as it is and once with a few components
// restyled (STORYBOOK_VARIANT=demo).
//
//   pnpm exec turbo run demo      (builds the report viewer first; needs Chromium: npx playwright install chromium)

import path from 'node:path';

import * as Effect from 'effect/Effect';
import { FileSystem } from 'effect/FileSystem';
import * as ChildProcess from 'effect/process/ChildProcess';

import { Failure, runMain, STOP_TIMEOUT } from '../../../packages/cli/src/runtime.ts';

const site = path.resolve(import.meta.dirname, '..');
const cli = path.resolve(site, '..', '..', 'packages', 'cli');
const fixture = path.join(cli, '__tests__', 'react');
const out = path.join(site, 'public', 'demo');

const run = Effect.fnUntraced(function* (command: string, args: string[], options: ChildProcess.CommandOptions = {}) {
  const child = yield* ChildProcess.make(command, args, {
    stdin: 'inherit',
    stdout: 'inherit',
    stderr: 'inherit',
    detached: false,
    forceKillAfter: STOP_TIMEOUT,
    extendEnv: true,
    ...options,
    env: { NODE_OPTIONS: '--disable-warning=ExperimentalWarning', ...options.env },
  });
  const status = yield* child.exitStatus;
  if (status._tag === 'Signaled' || status.code !== 0)
    return yield* new Failure({ message: `\nThe sample report could not be built: ${command} ${args.join(' ')} failed.` });
}, Effect.scoped);
const script = (name: string, args: string[], env?: Record<string, string>) =>
  run(process.execPath, [path.join(cli, 'src', name), ...args], { env });

const buildReport = Effect.gen(function* () {
  const fs = yield* FileSystem;
  const tmp = yield* fs.makeTempDirectoryScoped({ prefix: 'storydiff-demo-' });
  if (!(yield* fs.exists(path.join(fixture, 'node_modules'))))
    yield* run('pnpm', ['install', '--frozen-lockfile', '--filter', 'storydiff-react-fixture'], { cwd: fixture });
  for (const [side, variant] of [
    ['base', 'base'],
    ['head', 'demo'],
  ] as const) {
    const built = path.join(tmp, `static-${side}`);
    yield* run('npx', ['storybook', 'build', '--output-dir', built], { cwd: fixture, env: { STORYBOOK_VARIANT: variant } });
    yield* script('capture.ts', ['--static', built, '--out', path.join(tmp, side), '--themes', 'light,dark']);
  }
  yield* script('diff.ts', ['--base', path.join(tmp, 'base'), '--head', path.join(tmp, 'head'), '--out', path.join(tmp, 'out')]);
  yield* fs.makeDirectory(out, { recursive: true });
  yield* script('html-report.ts', ['--report', path.join(tmp, 'out', 'report.json'), '--out', path.join(out, 'index.html')], {
    STORYDIFF_LABEL: 'Sample report',
    GITHUB_REPOSITORY: '',
    PR_NUMBER: '',
    HEAD_SHA: '',
  });
});

runMain(buildReport.pipe(Effect.catchTag('PlatformError', (cause) => new Failure({ message: cause.message, cause }))));
