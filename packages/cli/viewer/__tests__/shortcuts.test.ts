// The shortcut registry drives the key handler, the tooltips, the command menu's hints and the sheet.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { SHORTCUTS, getShortcutHint, getShortcutKeys, getShortcutSheet, matchShortcut, type ShortcutId } from '../src/lib/shortcuts.ts';

const press = (key: string, mods: { metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean } = {}) => ({
  key,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  ...mods,
});
const ALL = { isReview: true, canComment: true, isLive: true, hasDevices: true };
const NONE = { isReview: false, canComment: false, isLive: false, hasDevices: false };
const IDS = Object.keys(SHORTCUTS).filter((id): id is ShortcutId => Object.hasOwn(SHORTCUTS, id));

describe('the shortcut registry', () => {
  it('shows every shortcut with at least one key', () => {
    for (const id of IDS) {
      assert.ok(SHORTCUTS[id].keys.length > 0, id);
      assert.ok(SHORTCUTS[id].display.length > 0, id);
      assert.ok(SHORTCUTS[id].label, id);
    }
  });

  it('gives no key to two shortcuts the page handles', () => {
    const seen = new Map<string, ShortcutId>();
    for (const id of IDS) {
      const shortcut: { keys: readonly string[]; hasMod?: boolean; isLocal?: boolean } = SHORTCUTS[id];
      if (shortcut.isLocal) continue;
      for (const key of shortcut.keys) {
        const chord = `${shortcut.hasMod ? 'mod+' : ''}${key}`;
        assert.equal(seen.get(chord), undefined, `${chord}: ${seen.get(chord)} and ${id}`);
        seen.set(chord, id);
      }
    }
  });

  it('matches keys as the old viewer did', () => {
    assert.equal(matchShortcut(press('j'), NONE), 'next');
    assert.equal(matchShortcut(press('J'), NONE), 'next');
    assert.equal(matchShortcut(press('ArrowDown'), NONE), 'next');
    assert.equal(matchShortcut(press('k'), NONE), 'prev');
    assert.equal(matchShortcut(press('k', { metaKey: true }), NONE), 'palette');
    assert.equal(matchShortcut(press('K', { ctrlKey: true }), NONE), 'palette');
    assert.equal(matchShortcut(press('='), NONE), 'zoomIn');
    assert.equal(matchShortcut(press('+'), NONE), 'zoomIn');
    assert.equal(matchShortcut(press('3'), NONE), 'modeSwipe');
    assert.equal(matchShortcut(press('?'), NONE), 'shortcuts');
  });

  it('leaves alone what the report does not offer, or what has a modifier', () => {
    assert.equal(matchShortcut(press('r'), NONE), null);
    assert.equal(matchShortcut(press('r'), ALL), 'reject');
    assert.equal(matchShortcut(press('l'), NONE), null);
    assert.equal(matchShortcut(press('l'), ALL), 'live');
    assert.equal(matchShortcut(press('p'), NONE), null);
    assert.equal(matchShortcut(press('p'), ALL), 'device');
    assert.equal(matchShortcut(press('j', { altKey: true }), NONE), null);
    assert.equal(matchShortcut(press('d', { metaKey: true }), NONE), null);
    assert.equal(matchShortcut(press('Escape'), NONE), null, 'handled where it applies');
    assert.equal(matchShortcut(press(' '), NONE), null, 'handled where it applies');
    assert.equal(matchShortcut(press('ArrowLeft'), NONE), null, 'handled where it applies');
  });

  it('shows the platform modifier in the key chips', () => {
    assert.deepEqual(getShortcutKeys('palette', { isMac: true }), ['⌘', 'K']);
    assert.deepEqual(getShortcutKeys('palette', { isMac: false }), ['Ctrl', 'K']);
    assert.deepEqual(getShortcutKeys('next', { isMac: true }), ['J', '↓']);
    assert.equal(getShortcutHint('zoomOut'), '−');
  });

  it('lists in the sheet what the report offers, by group', () => {
    const sheet = getShortcutSheet(NONE);
    assert.deepEqual(
      sheet.map(({ group }) => group),
      ['General', 'Stories', 'Compare', 'View', 'Review'],
    );
    const listed = sheet.flatMap(({ ids }) => ids);
    assert.ok(!listed.includes('reject') && !listed.includes('live'));
    assert.ok(listed.includes('escape') && listed.includes('tree'), 'the local keys are in the sheet too');
    assert.equal(getShortcutSheet(ALL).flatMap(({ ids }) => ids).length, IDS.length);
  });
});
