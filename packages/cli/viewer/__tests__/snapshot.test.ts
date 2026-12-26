// The page a rendered snapshot is shown as (its frame's srcdoc), made once per snapshot on the stage
// and kept for the latest few only.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { getSrcdoc } from '../src/features/stage/utils/snapshot.ts';
import type { SnapshotRef } from '../src/lib/model.ts';

const snapshot = (html: string): SnapshotRef => ({
  html,
  css: ['a'],
  htmlAttrs: {},
  bodyAttrs: {},
  w: 100,
  h: 50,
  page: { x: 0, y: 0, w: 1280, h: 720 },
});

describe('snapshot pages', () => {
  it('is the story with its CSS and no script', () => {
    const page = getSrcdoc(snapshot('<div id="storybook-root">Hi</div>'), { a: 'div{color:red}</style><script>' });
    assert.match(
      page,
      /^<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; [^"]*"><style>div\{color:red\}<\\\/style><script><\/style>/,
    );
    assert.match(page, /<body><div id="storybook-root">Hi<\/div><\/body><\/html>$/);
  });

  it('is made once while it is on the stage, and again once it has left', () => {
    const before = snapshot('<p>before</p>');
    const after = snapshot('<p>after</p>');
    const styles: Record<string, string> = { a: 'p{color:red}' };
    const first = getSrcdoc(before, styles);
    getSrcdoc(after, styles);
    styles.a = 'p{color:blue}';
    // NOTE: the old CSS shows that the page was not made again.
    assert.equal(getSrcdoc(before, styles), first);
    for (let n = 0; n < 4; n++) getSrcdoc(snapshot(`<p>${n}</p>`), styles);
    assert.match(getSrcdoc(before, styles), /color:blue/);
  });
});
