import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

globalThis.window = new EventTarget();
const { createPressTracker } = await import('../../../dev/utils/pressTracker.js');

const fire = (type) => window.dispatchEvent(new Event(type));
let presses;

beforeEach(() => {
    presses?.stop();
    presses = createPressTracker();
    presses.start();
});

test('with no press under way, it runs straight away', () => {
    let ran = 0;
    presses.afterPress(() => ran++);
    assert.equal(ran, 1);
});

test('during a press, it waits for the release (or a cancel), once', () => {
    let ran = 0;
    fire('pointerdown');
    presses.afterPress(() => ran++);
    assert.equal(ran, 0);
    fire('pointerup');
    assert.equal(ran, 1);
    fire('pointerup');
    assert.equal(ran, 1);

    fire('pointerdown');
    presses.afterPress(() => ran++);
    fire('pointercancel');
    assert.equal(ran, 2);
});

test('a press that ends without a release (context menu, drag) doesn\'t leave it waiting next time', () => {
    let ran = 0;
    fire('pointerdown');
    fire('contextmenu');
    presses.afterPress(() => ran++);
    assert.equal(ran, 1);
});

test('stopped, it no longer follows presses', () => {
    presses.stop();
    fire('pointerdown');
    let ran = 0;
    presses.afterPress(() => ran++);
    assert.equal(ran, 1);
});
