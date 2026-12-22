// Checks that a commit is atomic, as CLAUDE.md asks: one logical change, named for what it is.
// The message's format is commitlint's job (.commitlintrc); this looks at what the commit holds.
// Run by the commit-msg hook (`atomic-commits.ts <message file>`) and in CI (`--range A..B`
// for a pull request's commits, `--title <file>` for its title).
// A person can bypass it knowingly with ATOMIC_OK=1; `git commit --no-verify` skips all hooks.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

const git = (...args: string[]): string => execFileSync('git', args, { encoding: 'utf8' }).trim();

const isDoc = (f: string) => /\.(md|mdx|txt)$/i.test(f) || f.startsWith('skills/') || f.startsWith('.agents/') || f === 'LICENSE';
const isTest = (f: string) => /(^|\/)test\//.test(f) || /\.test\.[cm]?[jt]sx?$/.test(f);
const isCi = (f: string) => f.startsWith('.github/') || f.startsWith('.husky/') || f === '.commitlintrc';
const isLock = (f: string) => /(^|\/)(package-lock\.json|pnpm-lock\.yaml)$/.test(f);

/** The part of the repo a file belongs to; files that go along with any change belong to none. */
export function area(f: string): string | null {
  if (isDoc(f) || isLock(f) || isTest(f)) return null;
  const m = /^(packages|apps|actions)\/([^/]+)\//.exec(f) ?? /^(ios|android|react-native)\//.exec(f);
  if (m) return m[2] ? `${m[1]}/${m[2]}` : m[1];
  return null; // root config, workflows, hooks
}

export interface Verdict {
  errors: string[];
  warnings: string[];
}

/** Judge one commit from its message and the files it changes. */
export function check(message: string, files: string[]): Verdict {
  const errors: string[] = [];
  const warnings: string[] = [];
  const subject = message.split('\n').find((l) => l.trim() && !l.startsWith('#')) ?? '';
  if (/^(fixup! |squash! |amend! )/.test(subject)) return { errors, warnings };

  const m = /^([a-z]+)(\(([^)]+)\))?(!)?: (.+)$/.exec(subject);
  if (!m) return { errors, warnings }; // not a conventional subject: commitlint reports that
  const [, type, , , , what] = m;
  if (/^merge /i.test(what)) return { errors, warnings }; // a merge holds whatever the branches held

  // Two changes in one subject is the usual sign of two commits.
  const twoVerbs = /^(\w+ ){1,6}and (add|fix|remove|rename|move|update|change|make|use|convert|split|bump)\b/i;
  if (/(, and | and also |; | \+ | & )/.test(what) || twoVerbs.test(what)) {
    errors.push(`The subject describes more than one change ("${what}"). Split it into one commit per change.`);
  }

  // The type has to match what is in the commit.
  const besides = (ok: (f: string) => boolean) => files.filter((f) => !ok(f) && !isLock(f));
  const mismatch = (kind: string, rest: string[]) => {
    if (rest.length) errors.push(`A ${kind} commit that also changes: ${rest.slice(0, 5).join(', ')}. Commit that separately.`);
  };
  if (type === 'docs') mismatch('docs', besides(isDoc));
  if (type === 'test') mismatch('test', besides((f) => isTest(f) || isDoc(f)));
  if (type === 'ci') mismatch('ci', besides((f) => isCi(f) || isDoc(f)));

  const areas = [...new Set(files.map(area).filter((a): a is string => a !== null))];
  if (areas.length > 1) warnings.push(`This commit changes ${areas.length} parts of the repo (${areas.join(', ')}). Fine if it is one change; otherwise split it.`);
  return { errors, warnings };
}

function report(label: string, v: Verdict): boolean {
  for (const w of v.warnings) console.error(`atomic: note${label}: ${w}`);
  for (const e of v.errors) console.error(`atomic:${label} ${e}`);
  return v.errors.length === 0;
}

if (process.argv[1]?.endsWith('atomic-commits.ts')) {
  const args = process.argv.slice(2);
  let ok = true;
  if (args[0] === '--range') {
    for (const sha of git('rev-list', '--no-merges', args[1]).split('\n').filter(Boolean)) {
      const files = git('diff-tree', '--no-commit-id', '--name-only', '-r', sha).split('\n').filter(Boolean);
      ok = report(` ${sha.slice(0, 7)}`, check(git('log', '-1', '--format=%B', sha), files)) && ok;
    }
  } else if (args[0] === '--title') {
    // A pull request title: the subject rules only, as there is no single set of files.
    ok = report(' title', check(fs.readFileSync(args[1], 'utf8'), []));
  } else if (args[0]) {
    const files = git('diff', '--cached', '--name-only').split('\n').filter(Boolean);
    ok = report('', check(fs.readFileSync(args[0], 'utf8'), files));
    if (!ok && process.env.ATOMIC_OK === '1') {
      console.error('atomic: ATOMIC_OK=1 is set, committing anyway.');
      ok = true;
    }
    if (!ok) console.error('atomic: see CLAUDE.md. If this really is one change, rerun with ATOMIC_OK=1.');
  }
  process.exit(ok ? 0 : 1);
}
