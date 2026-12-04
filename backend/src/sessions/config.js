/** Attached viewer heartbeat TTL (must keep pinging while UI is open). */
export function getSessionTtlMs() {
    const slicerOverride = Number(process.env.SLICER_GUI_SESSION_TTL_SECONDS);
    if (Number.isFinite(slicerOverride) && slicerOverride > 0) {
        return slicerOverride * 1000;
    }
    return Number(process.env.VIEWER_SESSION_TTL_SECONDS || 120) * 1000;
}

export function getSessionTtlSeconds() {
    return Math.round(getSessionTtlMs() / 1000);
}

/** Parked (soft-released) seat TTL, no heartbeat needed: Full Slicer keep-alive after Close. */
export function getWarmIdleTtlMs() {
    const warm = Number(process.env.SLICER_GUI_WARM_IDLE_SECONDS);
    return Number.isFinite(warm) && warm > 0 ? warm * 1000 : 30 * 60 * 1000;
}

export function getWarmIdleTtlSeconds() {
    return Math.round(getWarmIdleTtlMs() / 1000);
}

export function getWatchdogIntervalMs() {
    return Number(
        process.env.VIEWER_SESSION_WATCHDOG_INTERVAL_MS
        || process.env.SLICER_GUI_WATCHDOG_INTERVAL_MS
        || 30000
    );
}

export const VIEWER_RELEASE_MODES = Object.freeze({
    /** Keep runtime warm; extend lease to warm-idle TTL (no container stop). */
    SOFT: 'soft',
    /** End lease and stop the runtime (container / remote seat). */
    HARD: 'hard'
});

export function normalizeViewerReleaseMode(mode, { supportsSoft = false } = {}) {
    if (supportsSoft && String(mode || '').toLowerCase() === VIEWER_RELEASE_MODES.SOFT) {
        return VIEWER_RELEASE_MODES.SOFT;
    }
    return VIEWER_RELEASE_MODES.HARD;
}
