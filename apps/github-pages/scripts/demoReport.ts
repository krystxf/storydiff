// Builds the sample report shown on the home page: the real scripts of packages/cli, run on the
// React Storybook in packages/cli/__tests__/react, once as it is and once with a few components
// restyled (STORYBOOK_VARIANT=demo).
//
//   pnpm exec turbo run demo      (builds the report viewer first; needs Chromium: npx playwright install chromium)

import { spawnSync, type SpawnSyncOptions } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const site = path.resolve(import.meta.dirname, '..');
const cli = path.resolve(site, '..', '..', 'packages', 'cli');
const fixture = path.join(cli, '__tests__', 'react');
const out = path.join(site, 'public', 'demo');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'storydiff-demo-'));

const run = (command: string, args: string[], options: SpawnSyncOptions = {}): void => {
  const r = spawnSync(command, args, {
    stdio: 'inherit',
    ...options,
    env: { ...process.env, NODE_OPTIONS: '--disable-warning=ExperimentalWarning', ...options.env },
  });
  if (r.status !== 0) {
    console.error(`\nThe sample report could not be built: ${command} ${args.join(' ')} failed.`);
    process.exit(1);
  }
};
const script = (name: string, args: string[], env?: NodeJS.ProcessEnv): void =>
  run(process.execPath, [path.join(cli, 'src', name), ...args], { env });

try {
  if (!fs.existsSync(path.join(fixture, 'node_modules')))
    run('pnpm', ['install', '--frozen-lockfile', '--filter', 'storydiff-react-fixture'], { cwd: fixture });
  for (const [side, variant] of [
    ['base', 'base'],
    ['head', 'demo'],
  ] as const) {
    const built = path.join(tmp, `static-${side}`);
    run('npx', ['storybook', 'build', '--output-dir', built], { cwd: fixture, env: { STORYBOOK_VARIANT: variant } });
    script('capture.ts', ['--static', built, '--out', path.join(tmp, side), '--themes', 'light,dark']);
  }
  script('diff.ts', ['--base', path.join(tmp, 'base'), '--head', path.join(tmp, 'head'), '--out', path.join(tmp, 'out')]);
  fs.mkdirSync(out, { recursive: true });
  script('html-report.ts', ['--report', path.join(tmp, 'out', 'report.json'), '--out', path.join(out, 'index.html')], {
    STORYDIFF_LABEL: 'Sample report',
    GITHUB_REPOSITORY: '',
    PR_NUMBER: '',
    HEAD_SHA: '',
  });
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
