import test from 'node:test';
import assert from 'node:assert/strict';
import { ConflictError } from '../../../backend/src/utils/errors.js';

// ── ConflictError shape ───────────────────────────────────────────────────────

test('ConflictError has statusCode 409', () => {
    assert.equal(new ConflictError('x').statusCode, 409);
});

test('ConflictError carries the code it was given', () => {
    const err = new ConflictError('msg', 'LIST_CHANGED', 'user_lookup.list_changed');
    assert.equal(err.code, 'LIST_CHANGED');
    assert.equal(err.messageKey, 'user_lookup.list_changed');
});

test('ConflictError is an operational error', () => {
    assert.equal(new ConflictError('x').isOperational, true);
});
