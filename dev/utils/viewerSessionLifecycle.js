/**
 * Shared browser-side viewer session lifecycle: heartbeats while open, release on tab close.
 */

const DEFAULT_HEARTBEAT_MS = 30000;
const RELEASE_DEFER_MS = 2000;
const PENDING_RELEASE_KEY = 'viewer-session-release-pending';

function isReloadUnload() {
    try {
        const entry = performance.getEntriesByType('navigation')[0];
        if (entry?.type === 'reload') {
            return true;
        }
    } catch {
        /* ignore */
    }
    try {
        if (performance.navigation?.type === 1) {
            return true;
        }
    } catch {
        /* ignore */
    }
    return false;
}

export function attachViewerSessionLifecycle({
    sessionToken,
    heartbeatUrl,
    stopUrl,
    heartbeatIntervalMs = DEFAULT_HEARTBEAT_MS,
    heartbeatBody,
    releaseOnUnload = true,
    releaseMode = null,
    onHeartbeatFailed,
    onAccessLost
}) {
    if (!sessionToken || !heartbeatUrl || !stopUrl) {
        return { release: () => {}, stopHeartbeat: () => {} };
    }

    let released = false;
    let heartbeatTimer = null;
    let releaseTimer = null;

    const buildBody = (token) => {
        if (typeof heartbeatBody === 'function') {
            return heartbeatBody(token);
        }
        return { sessionToken: token };
    };

    const buildStopBody = (token) => {
        const base = buildBody(token);
        if (releaseMode) {
            return { ...base, mode: releaseMode };
        }
        return base;
    };

    const release = () => {
        if (released) return;
        released = true;
        if (heartbeatTimer) {
            clearInterval(heartbeatTimer);
            heartbeatTimer = null;
        }
        if (releaseTimer) {
            clearTimeout(releaseTimer);
            releaseTimer = null;
        }
        sessionStorage.removeItem(PENDING_RELEASE_KEY);
        fetch(stopUrl, {
            method: 'POST',
            credentials: 'include',
            keepalive: true,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(buildStopBody(sessionToken))
        }).catch(() => {});
    };

    const sendHeartbeat = async () => {
        if (released) return;
        try {
            const response = await fetch(heartbeatUrl, {
                method: 'POST',
                credentials: 'include',
                cache: 'no-store',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(buildBody(sessionToken))
            });
            if (response.status === 404) {
                if (heartbeatTimer) {
                    clearInterval(heartbeatTimer);
                    heartbeatTimer = null;
                }
                onHeartbeatFailed?.();
            } else if (response.status === 403) {
                // Removed from the case: the server stopped the seat (CASE_ACCESS_LOST).
                const data = await response.json().catch(() => null);
                if (data?.error?.code === 'CASE_ACCESS_LOST') {
                    if (heartbeatTimer) {
                        clearInterval(heartbeatTimer);
                        heartbeatTimer = null;
                    }
                    released = true; // nothing left to release
                    onAccessLost?.(data.error.message);
                }
            }
        } catch {
            /* retry on next interval */
        }
    };

    const stopHeartbeat = () => {
        if (heartbeatTimer) {
            clearInterval(heartbeatTimer);
            heartbeatTimer = null;
        }
    };

    const cancelPendingRelease = () => {
        sessionStorage.removeItem(PENDING_RELEASE_KEY);
        if (releaseTimer) {
            clearTimeout(releaseTimer);
            releaseTimer = null;
        }
    };

    sendHeartbeat();
    heartbeatTimer = setInterval(sendHeartbeat, heartbeatIntervalMs);

    if (releaseOnUnload) {
        // Reload starts a new document which clears the pending flag in pageshow.
        // Tab close leaves the flag and deferred release runs after a short delay.
        window.addEventListener('pageshow', cancelPendingRelease);

        window.addEventListener('pagehide', (event) => {
            if (event.persisted || isReloadUnload()) {
                return;
            }
            sessionStorage.setItem(PENDING_RELEASE_KEY, sessionToken);
            releaseTimer = setTimeout(() => {
                releaseTimer = null;
                if (sessionStorage.getItem(PENDING_RELEASE_KEY) !== sessionToken) {
                    return;
                }
                sessionStorage.removeItem(PENDING_RELEASE_KEY);
                release();
            }, RELEASE_DEFER_MS);
        });
    }

    return { release, stopHeartbeat };
}

export async function stopViewerSession({
    stopUrl,
    sessionToken,
    body = {},
    keepalive = false
}) {
    if (!stopUrl) return;
    const payload = sessionToken ? { sessionToken, ...body } : body;
    await fetch(stopUrl, {
        method: 'POST',
        credentials: 'include',
        keepalive,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
    }).catch(() => {});
}

/**
 * What closing a Full Slicer viewer could lose. `sceneModified`: the scene changed since it was
 * loaded or saved, as Slicer tracks it (null if unknown: no answer, or a seat that doesn't say).
 * `seatWork`: { count, files: [{ name, changedCopy }] } of files in the seat's folder that aren't in the case (null if unknown).
 * `saveAsks`: times Slicer's own Save Data was chosen since the seat started (null if unknown).
 */
export async function readSeatUnsavedState({ statusUrl, seatId }) {
    const unknown = { sceneModified: null, seatWork: null, saveAsks: null };
    if (!statusUrl) return unknown;
    try {
        const url = new URL(statusUrl, window.location.origin);
        if (seatId) url.searchParams.set('seatId', String(seatId));
        // Closing waits for this, so not for long.
        const response = await fetch(url, { credentials: 'include', cache: 'no-store', signal: AbortSignal.timeout(3000) });
        const data = response.ok ? await response.json() : null;
        return {
            sceneModified: typeof data?.sceneModified === 'boolean' ? data.sceneModified : null,
            seatWork: Number.isInteger(data?.seatWork?.count) ? data.seatWork : null,
            saveAsks: Number.isInteger(data?.saveAsks) ? data.saveAsks : null,
        };
    } catch {
        return unknown;
    }
}
