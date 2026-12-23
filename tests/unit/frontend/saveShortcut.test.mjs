import test from 'node:test';
import assert from 'node:assert/strict';
import { isSaveShortcut } from '../../../dev/utils/saveShortcut.js';

const key = (k, mods = {}) => ({ key: k, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...mods });

test('Ctrl+S, and Cmd+S on a Mac, are the save shortcut, whatever the letter case', () => {
    assert.equal(isSaveShortcut(key('s', { ctrlKey: true })), true);
    assert.equal(isSaveShortcut(key('S', { metaKey: true })), true);
});

test('S alone, or with Alt or Shift, or another letter, is not', () => {
    assert.equal(isSaveShortcut(key('s')), false);
    assert.equal(isSaveShortcut(key('s', { ctrlKey: true, altKey: true })), false);
    assert.equal(isSaveShortcut(key('s', { ctrlKey: true, shiftKey: true })), false);
    assert.equal(isSaveShortcut(key('a', { ctrlKey: true })), false);
    assert.equal(isSaveShortcut({ ctrlKey: true }), false);
});
