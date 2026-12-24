// What the CLI makes of a React Native capture that has ended (src/native/run.ts): the text for one that
// failed, and whether its screenshots are kept for later runs. And where it finds the capture script.
//
//   pnpm --filter storydiff-cli test

import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, it } from 'node:test';

import { completeCapture, nativeCaptureFailure } from '../src/native/run.ts';
import { sharedFile } from '../src/native/shared.ts';
import { runEffect } from './helpers.ts';
import { project } from './native-project.ts';

describe('a React Native capture that failed', () => {
  it("points at Metro's output", async () => {
    const out = project('capture-failed', { 'metro.log': '' });
    assert.equal(
      await runEffect(nativeCaptureFailure(out, 'your working tree')),
      `Capturing your working tree on the device failed (see above). Metro's output is in ${path.join(out, 'metro.log')}`,
    );
  });

  it('says when the app did not render the stories, and that this is no visual change', async () => {
    const out = project('capture-stuck', { 'metro.log': '', 'stuck-screen.png': '' });
    assert.equal(
      await runEffect(nativeCaptureFailure(out, '001d632')),
      'The app did not render the stories of 001d632: the device showed the same screen from story to story (see above; ' +
        `the screen is saved as ${path.join(out, 'stuck-screen.png')}). This is not a visual change, so there is no report. ` +
        `Run storydiff again; if it happens again, look for the app's error in ${path.join(out, 'metro.log')}`,
    );
  });
});

describe('the cached base screenshots', () => {
  const captured = { file: 'button--primary__light.png' };
  it('are kept only from a capture that got every story', () => {
    assert.equal(completeCapture({ exitedOk: true, manifest: [captured, captured] }), true);
    assert.equal(completeCapture({ exitedOk: true, manifest: [] }), true, 'a base without stories');
    assert.equal(
      completeCapture({ exitedOk: true, manifest: [captured, { file: null }] }),
      false,
      'a story failed: it would show as added in every later run',
    );
    assert.equal(completeCapture({ exitedOk: false, manifest: [captured] }), false, 'the capture process failed');
  });
});

describe('the code shared with the React Native action', () => {
  it('is used where the action has it', () => {
    assert.equal(
      sharedFile('actions/react-native/scripts/capture'),
      path.resolve(import.meta.dirname, '../../../actions/react-native/scripts/capture.ts'),
    );
    assert.throws(() => sharedFile('actions/react-native/scripts/nothing'), /storydiff is incomplete/);
  });
});
