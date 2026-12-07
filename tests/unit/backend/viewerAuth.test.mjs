import test from 'node:test';
import assert from 'node:assert/strict';
import { mock } from 'node:test';

// nginx auth_request calls /api/internal/viewer-auth before proxying to a viewer
// container. isViewerPathAllowed must accept a user's own seats and reject
// everyone else's, mirroring how nginx/default.conf builds container names from the path.
mock.module('../../../backend/src/middleware/authMiddleware.js', {
    namedExports: { authenticateToken: (req, res, next) => next() }
});

const { isViewerPathAllowed } = await import('../../../backend/src/routes/viewerAuth.js');

const ME = { id: 'aaaa-1111', role: 'user' };
const ADMIN = { id: 'bbbb-2222', role: 'admin' };

test('a user can open their own Full Slicer seats', () => {
    assert.equal(isViewerPathAllowed('/slicer-gui/user-aaaa-1111-seat1/slicer-vnc.html', ME), true);
    assert.equal(isViewerPathAllowed('/slicer-gui/user-aaaa-1111-seat2/websockify', ME), true);
    assert.equal(isViewerPathAllowed('/slicer-gui/user-aaaa-1111/vnc.html', ME), true);
});

test("a user cannot open someone else's Full Slicer seat", () => {
    assert.equal(isViewerPathAllowed('/slicer-gui/user-cccc-3333-seat1/vnc.html', ME), false);
    assert.equal(isViewerPathAllowed('/slicer-gui/user-cccc-3333/vnc.html', ME), false);
});

test('a seat path that only starts with the user id is rejected', () => {
    // Would be container slicer-gui-aaaa-1111x-seat1 — a different user.
    assert.equal(isViewerPathAllowed('/slicer-gui/user-aaaa-1111x-seat1/', ME), false);
    assert.equal(isViewerPathAllowed('/slicer-gui/user-aaaa-1111-seat/', ME), false);
    assert.equal(isViewerPathAllowed('/slicer-gui/user-aaaa-1111-seat1x/', ME), false);
});

test('site admins get no access to other users seats', () => {
    assert.equal(isViewerPathAllowed('/slicer-gui/user-aaaa-1111-seat1/', ADMIN), false);
});

test('the shared debug desktop is admin-only', () => {
    assert.equal(isViewerPathAllowed('/slicer-gui/vnc.html', ME), false);
    assert.equal(isViewerPathAllowed('/slicer-gui/vnc.html', ADMIN), true);
});

test('Trame paths are refused: the Trame viewer is gone', () => {
    for (const path of ['/trame/', '/trame-session/user-aaaa-1111/index.html', '/trame-session-port/9003/']) {
        assert.equal(isViewerPathAllowed(path, ME), false);
        assert.equal(isViewerPathAllowed(path, ADMIN), false);
    }
});

test('unknown paths and missing users are rejected', () => {
    assert.equal(isViewerPathAllowed('/api/cases', ME), false);
    assert.equal(isViewerPathAllowed('', ME), false);
    assert.equal(isViewerPathAllowed('/slicer-gui/user-aaaa-1111-seat1/', null), false);
});
