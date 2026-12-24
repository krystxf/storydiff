// Which platform a run is for: what the project is, or --platform. The options of a run that is not for
// the web, and what the CLI says to those that do not fit.
//
//   pnpm --filter storydiff-cli test

import assert from 'node:assert/strict';
import path from 'node:path';
import { before, describe, it } from 'node:test';

import { choosePlatform, detectPlatform } from '../src/native/platform.ts';
import { DEFAULT_START_COMMAND, nativeOptions } from '../src/native/run.ts';
import { fixtureRepo, ok, runEffect, script, tempDir } from './helpers.ts';
import { pkg, project } from './native-project.ts';

const tmp = tempDir('storydiff-native-options-');

describe('the platform of a project', () => {
  it('is React Native with a .rnstorybook folder or the @storybook/react-native package', async () => {
    assert.equal(
      (await runEffect(detectPlatform(project('rn-folder', { '.rnstorybook/main.ts': '', 'package.json': pkg({ expo: '58' }) })))).platform,
      'react-native',
    );
    const byPackage = await runEffect(
      detectPlatform(project('rn-package', { 'package.json': pkg({ '@storybook/react-native': '11', storybook: '11' }) })),
    );
    assert.deepEqual([byPackage.platform, byPackage.note], ['react-native', undefined]);
    assert.equal(
      (await runEffect(detectPlatform(project('rn-config', { 'sb/main.ts': '', 'package.json': pkg({}) }), 'sb'))).platform,
      'react-native',
    );
  });

  it('is React Native by its dependencies when its devDependencies are not a list of packages', async () => {
    const files = { 'package.json': '{ "dependencies": { "@storybook/react-native": "11" }, "devDependencies": null }' };
    assert.equal((await runEffect(detectPlatform(project('rn-null', files)))).platform, 'react-native');
  });

  it('is web otherwise, also when nothing says so', async () => {
    assert.equal(
      (
        await runEffect(
          detectPlatform(project('web', { '.storybook/main.ts': '', 'package.json': pkg({ '@storybook/react-vite': '10' }) })),
        )
      ).platform,
      'web',
    );
    assert.equal((await runEffect(detectPlatform(project('none', { 'README.md': '' })))).platform, 'web');
  });

  it('is web in a project with both, and says how to get the other', async () => {
    const both = project('both', {
      '.storybook/main.ts': '',
      '.rnstorybook/main.ts': '',
      'package.json': pkg({ '@storybook/react-native': '11' }),
    });
    const d = await runEffect(detectPlatform(both));
    assert.equal(d.platform, 'web');
    assert.match(d.note!, /comparing the web one\. Pass --platform react-native/);
    const native = await runEffect(choosePlatform('react-native', both));
    assert.deepEqual([native.platform, native.note], ['react-native', undefined]);
    assert.equal((await runEffect(choosePlatform('web', both))).note, undefined);
  });

  it('is that of an Xcode project or a Gradle one where there is no Storybook', async () => {
    const detect = (name: string, files: Record<string, string>) => runEffect(detectPlatform(project(name, files)));
    assert.equal((await detect('ios', { 'App.xcodeproj/project.pbxproj': '' })).platform, 'ios');
    assert.equal((await detect('ios-workspace', { 'App.xcworkspace/contents.xcworkspacedata': '' })).platform, 'ios');
    assert.equal((await detect('android', { gradlew: '' })).platform, 'android');
    const both = await detect('ios-and-android', { 'App.xcodeproj/project.pbxproj': '', gradlew: '' });
    assert.equal(both.platform, 'ios');
    assert.match(both.note!, /comparing the iOS stories\. Pass --platform android for the others/);
    assert.equal((await detect('web-in-ios', { 'App.xcodeproj/project.pbxproj': '', '.storybook/main.ts': '' })).platform, 'web');
    assert.equal((await detect('rn-in-ios', { gradlew: '', '.rnstorybook/main.ts': '' })).platform, 'react-native');
  });

  it('takes --platform over what it finds and refuses an unknown one', async () => {
    const web = project('web-forced', { '.storybook/main.ts': '' });
    assert.equal((await runEffect(choosePlatform('react-native', web))).platform, 'react-native');
    assert.equal((await runEffect(choosePlatform('rn', web))).platform, 'react-native');
    assert.equal((await runEffect(choosePlatform('android', web))).platform, 'android');
    await assert.rejects(runEffect(choosePlatform('watch', web)), /--platform must be web, react-native, ios or android, not "watch"/);
  });
});

describe('the React Native options', () => {
  it('have defaults', () => {
    assert.deepEqual(nativeOptions({}), {
      devices: [],
      os: undefined,
      app: { scheme: undefined, project: undefined, module: undefined, variant: undefined, test: undefined },
      configPath: '.rnstorybook',
      startCommand: DEFAULT_START_COMMAND,
      wsPort: 0,
    });
    assert.doesNotMatch(DEFAULT_START_COMMAND, /--ios/); // storydiff opens the app, on the simulator it chose
  });

  it('take a folder in any spelling as the same one', () => {
    for (const given of ['./.rnstorybook', '.rnstorybook/', './/.rnstorybook//']) {
      assert.equal(nativeOptions({ 'config-path': given }).configPath, nativeOptions({}).configPath, given);
    }
    assert.equal(nativeOptions({ 'config-path': './config/storybook/' }).configPath, path.normalize('config/storybook'));
    assert.equal(nativeOptions({ 'config-path': '.' }).configPath, '.');
  });

  it('are read from the command line', () => {
    const { app, ...options } = nativeOptions({
      device: ' iPhone 17, Pixel_9_API_36,',
      os: '26.5',
      'config-path': 'sb',
      'start-command': 'pnpm metro',
      'ws-port': '7007',
    });
    assert.deepEqual(options, {
      devices: ['iPhone 17', 'Pixel_9_API_36'],
      os: '26.5',
      configPath: 'sb',
      startCommand: 'pnpm metro',
      wsPort: 7007,
    });
    assert.ok(Object.values(app).every((value) => value === undefined));
    const given = {
      scheme: 'App Dev',
      project: 'ios/App.xcworkspace',
      module: 'feature:ui',
      variant: 'freeDebug',
      test: 'AppTests/Stories',
    };
    assert.deepEqual(nativeOptions({ ...given, project: 'ios/App.xcworkspace/' }).app, given);
  });

  it('refuse what cannot work', () => {
    assert.throws(() => nativeOptions({ device: true }), /--device needs a value/);
    assert.throws(() => nativeOptions({ 'ws-port': 'abc' }), /--ws-port needs a port number/);
    assert.throws(() => nativeOptions({ 'ws-port': '70000' }), /--ws-port needs a port number/);
    assert.throws(() => nativeOptions({ 'config-path': '../other' }), /--config-path must be a folder inside the app/);
    for (const project of ['/tmp/App.xcodeproj', '../App.xcodeproj', 'App'])
      assert.throws(() => nativeOptions({ project }), /--project must be an \.xcodeproj or \.xcworkspace inside this folder/, project);
  });
});

describe('storydiff CLI for React Native', () => {
  const repo = path.join(tmp, 'repo');
  const app = path.join(repo, 'apps', 'web');
  const cli = (cwd: string, ...args: string[]) => script('cli.ts', [...args, '--no-open'], cwd);
  before(() => fixtureRepo(repo, app));

  it('lists the options in --help', () => {
    const help = ok(cli(app, '--help')).stdout;
    for (const option of [
      '--platform <name>',
      '--device <name|id>',
      '--os <version>',
      '--config-path <dir>',
      '--start-command <cmd>',
      '--ws-port <n>',
      '--project <path>',
      '--scheme <name>',
      '--module <name>',
      '--variant <name>',
      '--test <name>',
    ]) {
      assert.ok(help.includes(option), option);
    }
    assert.match(help, /Default: iPhone 18 Pro Max/);
  });

  it('refuses an unknown platform', () => {
    const r = cli(app, '--platform', 'watch');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /--platform must be web, react-native, ios or android, not "watch"/);
  });

  it('refuses the options of another platform', () => {
    for (const [args, said] of [
      [['--device', 'iPhone 17'], '--device is for --platform react-native, ios or android, and this run is --platform web.'],
      [['--platform', 'ios', '--build-command', 'make'], '--build-command is for --platform web, and this run is --platform ios.'],
      [['--platform', 'ios', '--module', 'app'], '--module is for --platform android, and this run is --platform ios.'],
      [['--platform', 'android', '--os', '26.5'], '--os is for --platform react-native or ios, and this run is --platform android.'],
    ] as const) {
      const r = cli(app, ...args);
      assert.equal(r.status, 1);
      assert.ok(r.stderr.includes(said), r.stderr);
    }
  });

  it('stays with the web when the options build a Storybook, whatever app is in the folder', () => {
    const r = cli(project('web-below-android', { gradlew: '' }), '--static-dir', 'web/storybook-static', '--device', 'x');
    assert.match(r.stderr, /--device is for .* this run is --platform web\./);
  });

  it('says what a React Native run needs before doing anything', () => {
    const r = cli(app, '--platform', 'react-native');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /There is no \.rnstorybook folder in .*Run storydiff in the Expo app's folder, or pass --config-path/);
    assert.doesNotMatch(r.stdout, /Building Storybook/);
  });
});
