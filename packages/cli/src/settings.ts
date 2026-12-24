// What a run is asked to do: by its options, by the environment, and by the folder it runs in.

import path from 'node:path';

import * as Effect from 'effect/Effect';

import { minDiffPixelsOf, themesProblem, thresholdOf } from './lib.ts';
import { fail } from './messages.ts';
import { choosePlatform } from './native/platform.ts';
import { nativeOptions } from './native/run.ts';
import type { Options } from './options.ts';
import type { Platform } from './report.ts';
import { attempt, type Failure } from './runtime.ts';
import { WORK_FOLDER } from './work-folder.ts';

const badOption = (message: string): Failure => fail(`storydiff: ${message} See storydiff --help.`);

export const readOption = <A>(read: () => A): Effect.Effect<A, Failure> => Effect.mapError(attempt(read), (e) => badOption(e.message));

/**
 * Both sides come from one machine and one browser, so unchanged stories match exactly, and a low
 * tolerance is safe. At pixelmatch's own 0.1 (still the web action's default) a box that goes from
 * white to #e5e5e5, or an outline button that loses its round corners, is unchanged.
 */
const DEFAULT_THRESHOLD = 0.03;

/** The options that not every kind of stories has. */
const ONLY_FOR = Object.entries<Platform[]>({
  'build-command': ['web'],
  'static-dir': ['web'],
  device: ['react-native', 'ios', 'android'],
  os: ['react-native', 'ios'],
  'config-path': ['react-native'],
  'start-command': ['react-native'],
  'ws-port': ['react-native'],
  scheme: ['ios'],
  project: ['ios'],
  module: ['android'],
  variant: ['android'],
  test: ['ios', 'android'],
});

const eitherOf = new Intl.ListFormat('en-GB', { type: 'disjunction' });

/** What the options and the environment ask for. Fails on one that cannot be used. */
export const readSettings = Effect.fnUntraced(function* ({ args, ref }: Options) {
  const opt = (name: string, fallback: string): string => (typeof args[name] === 'string' ? args[name] : fallback);
  /** A number option from its flag, else its environment variable, else the default. */
  const numberOption = (flag: string, envName: string, parse: typeof minDiffPixelsOf, fallback: number) => {
    const given = args[flag];
    const isFromFlag = typeof given === 'string';
    return Effect.mapError(
      attempt(() => String(parse(isFromFlag ? given : process.env[envName], isFromFlag ? `--${flag}` : envName, fallback))),
      (e) => badOption(`${e.message}.`),
    );
  };

  const native = yield* readOption(() => nativeOptions(args));
  const { platform, note } = yield* choosePlatform(
    typeof args.platform === 'string' ? args.platform : args.platform === undefined ? undefined : '',
    process.cwd(),
    native.configPath,
    args['build-command'] !== undefined || args['static-dir'] !== undefined,
  ).pipe(Effect.mapError((e) => badOption(e.message)));
  for (const [name, platforms] of ONLY_FOR) {
    if (args[name] !== undefined && !platforms.includes(platform))
      return yield* badOption(`--${name} is for --platform ${eitherOf.format(platforms)}, and this run is --platform ${platform}.`);
  }
  const themes = opt('themes', 'light,dark');
  const problem = themesProblem(themes);
  if (problem) return yield* badOption(`--themes: ${problem}.`);
  /** With --json stdout holds only the result. */
  const stdout: 'inherit' | number = args.json ? 2 : 'inherit';
  return {
    args,
    ref,
    native,
    platform,
    note,
    themes,
    buildCommand: opt('build-command', 'npx storybook build'),
    staticDir: opt('static-dir', 'storybook-static'),
    baseInstall: opt('base-install', ''),
    cacheLimit: Number(opt('cache-limit', '1000')) * 1e6,
    work: path.resolve(opt('out', WORK_FOLDER)),
    stdout,
    env: {
      ...process.env,
      NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --disable-warning=ExperimentalWarning`.trim(),
      MIN_DIFF_PIXELS: yield* numberOption('min-diff-pixels', 'MIN_DIFF_PIXELS', minDiffPixelsOf, 20),
      PIXELMATCH_THRESHOLD: yield* numberOption('threshold', 'PIXELMATCH_THRESHOLD', thresholdOf, DEFAULT_THRESHOLD),
      STORYDIFF_IGNORE_STORY_NAMES: opt('ignore-story-names', process.env.STORYDIFF_IGNORE_STORY_NAMES ?? 'All Variants'),
    },
  };
});

export type Settings = Effect.Success<ReturnType<typeof readSettings>>;
