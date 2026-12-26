// The command line of `storydiff`, read before anything else is done: a mistake must stop the run,
// not become a value or be ignored.

// Flags that take no value, so `storydiff --no-open main` still reads `main` as the branch.
const FLAGS = [
  'help',
  'version',
  'no-cache',
  'clear-cache',
  'no-open',
  'no-html',
  'no-a11y',
  'fail-on-changes',
  'review',
  'clear-approvals',
  'json',
  'no-focus',
  'no-unchanged-screenshots',
] as const;
// Options that take one (the next argument, or --name=value).
const VALUED = [
  'base',
  'platform',
  'build-command',
  'static-dir',
  'themes',
  'ignore-story-names',
  'min-diff-pixels',
  'threshold',
  'out',
  'cache-limit',
  'base-install',
  'port',
  'timeout',
  'device',
  'os',
  'config-path',
  'start-command',
  'ws-port',
  'scheme',
  'project',
  'module',
  'variant',
  'test',
] as const;
type Flag = (typeof FLAGS)[number];
export type Valued = (typeof VALUED)[number];
const isFlag = (name: string): name is Flag => FLAGS.some((flag) => flag === name);
const isValued = (name: string): name is Valued => VALUED.some((valued) => valued === name);
/** Those for which an empty value says something: nothing to skip, or the default. */
const CAN_BE_EMPTY = new Set(['ignore-story-names', 'min-diff-pixels', 'threshold', 'base-install']);
/** The longest time a timer can wait (2^31 - 1 ms), in minutes: a longer one would end at once. */
const MAX_TIMEOUT = 35_791;

export type Options = {
  /** By name. A flag that is off (`--json=false`) is left out. */
  args: Partial<Record<Flag, true> & Record<Valued, string>>;
  /** The branch, tag or commit to compare with, from the argument or --base. */
  ref: string | undefined;
};

/** Edit distance, for "did you mean" on a mistyped option. */
function distance(a: string, b: string): number {
  const at = (cells: number[], j: number): number => cells[j] ?? Infinity;
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++)
      next[j] = Math.min(at(row, j) + 1, at(next, j - 1) + 1, at(row, j - 1) + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return at(row, b.length);
}

/** An unknown option would swallow the next argument as its value: stop instead. */
function unknownOption(given: string): Error {
  const name = given.replace(/^-+/, '');
  const near = [...FLAGS, ...VALUED]
    .map((known) => ({ known, d: distance(name, known) }))
    .filter(({ known, d }) => d <= Math.max(1, Math.floor(known.length / 4)) || (name.length >= 3 && known.startsWith(name)))
    .sort((x, y) => x.d - y.d)[0];
  return new Error(`unknown option ${given}${near ? ` (did you mean --${near.known}?)` : ''}.`);
}

/** Read the arguments after `storydiff`; throws for one that is unknown, incomplete, contradictory or out of range. */
export function parseOptions(argv: string[]): Options {
  const args: Options['args'] = {};
  const refs: string[] = [];
  const rest = [...argv];
  for (let given = rest.shift(); given !== undefined; given = rest.shift()) {
    if (given === '-h') given = '--help';
    if (!given.startsWith('-')) {
      refs.push(given);
      continue;
    }
    const [, name, inline] = /^--([^=]+)(?:=([^]*))?$/.exec(given) ?? [];
    if (!name || !(isFlag(name) || isValued(name))) throw unknownOption(given.replace(/=.*/s, ''));
    if (isFlag(name)) {
      if (inline !== undefined && inline !== 'true' && inline !== 'false')
        throw new Error(`--${name} is on or off: --${name}, --${name}=true or --${name}=false (got ${JSON.stringify(inline)}).`);
      if (inline === 'false') delete args[name];
      else args[name] = true;
      continue;
    }
    const value = inline ?? rest.shift();
    if (value === undefined) throw new Error(`--${name} needs a value.`);
    if (inline === undefined && value.startsWith('--'))
      throw new Error(`--${name} needs a value, and is followed by ${value}. If that is the value: --${name}=${value}`);
    if (!value.trim() && !CAN_BE_EMPTY.has(name)) throw new Error(`--${name} needs a value (got an empty one).`);
    args[name] = name === 'device' && args.device ? `${args.device},${value}` : value;
  }
  if (args.help || args.version) return { args, ref: undefined };

  if (args.base !== undefined) refs.push(args.base);
  if (new Set(refs).size > 1) {
    const all = refs.map((ref, n) => (args.base !== undefined && n === refs.length - 1 ? `--base ${ref}` : ref));
    throw new Error(`expected one branch, got: ${all.join(' ')}.`);
  }
  for (const name of ['port', 'timeout', 'cache-limit'] as const)
    if (args[name] !== undefined && !/^\d+(\.\d+)?$/.test(args[name])) throw new Error(`--${name} needs a number.`);
  // Both say what the exit code means: a review whose changes are all approved is a success, and --fail-on-changes would fail it.
  if (args.review && args['fail-on-changes'])
    throw new Error(
      '--review and --fail-on-changes cannot be used together: with --review the exit code says whether the changes were approved (0) or not (1). Leave one out.',
    );
  if (args.review && args['no-html']) throw new Error('--review shows the HTML report, so --no-html cannot be used with it.');
  for (const name of ['port', 'timeout', 'no-focus'] as const)
    if (args[name] !== undefined && !args.review) throw new Error(`--${name} only applies to --review.`);
  if (Number(args.timeout ?? 0) > MAX_TIMEOUT)
    throw new Error(`--timeout can be ${MAX_TIMEOUT} minutes at most (about 24 days). Leave it out to wait for ever.`);
  return { args, ref: refs[0] };
}
