export const APP_VIEWS = Object.freeze({
    HOME: 'home',
    SETTINGS: 'settings',
    CASES: 'cases',
    ADMIN_REGISTRATIONS: 'admin-registrations',
    ADMIN_SUBJECTS: 'admin-subjects',
    MY_GROUPS: 'my-groups',
    WORKFLOWS: 'workflows'
});

export const DEFAULT_APP_VIEW = APP_VIEWS.HOME;

const VIEW_QUERY_KEY = 'view';

const VALID_VIEWS = new Set(Object.values(APP_VIEWS));

/**
 * Read SPA view state from the URL (survives refresh). Unknown views (including
 * removed ones, e.g. old My Projects links) read as none.
 */
export function readAppViewFromUrl(search = window.location.search) {
    const view = new URLSearchParams(search).get(VIEW_QUERY_KEY);
    return { currentView: VALID_VIEWS.has(view) ? view : null };
}

/** Deep-link params each view owns (an open case, an open workflow…). */
const VIEW_DEEP_LINK_PARAMS = Object.freeze({
    [APP_VIEWS.CASES]: ['case', 'viewer', 'subject'],
    [APP_VIEWS.WORKFLOWS]: ['workflow', 'tab', 'edit'],
    [APP_VIEWS.ADMIN_SUBJECTS]: ['subject'],
});

/**
 * Write SPA view state into the URL without reloading.
 * Keeps unrelated query params intact.
 * Drops other views' deep-link params, and with `clearDeepLink` (returning to a view via
 * the menu) the current view's too, so people land on its list.
 */
export function writeAppViewToUrl({
    currentView,
    replace = true,
    clearDeepLink = false
} = {}) {
    const url = new URL(window.location.href);
    const params = url.searchParams;
    const staying = (params.get(VIEW_QUERY_KEY) || DEFAULT_APP_VIEW) === (currentView || DEFAULT_APP_VIEW);

    if (!currentView || currentView === DEFAULT_APP_VIEW) {
        params.delete(VIEW_QUERY_KEY);
    } else {
        params.set(VIEW_QUERY_KEY, currentView);
    }

    // A deep link only means something on its own view. Leaving the view (or asking for its
    // list) must drop it — otherwise remounting restores the old detail (e.g. "only one case").
    // Views may share a param name (`subject`): only a view being stayed on keeps its own, so
    // the case list's ?subject= filter doesn't open a subject on the Subjects admin page.
    const own = new Set(staying && !clearDeepLink ? VIEW_DEEP_LINK_PARAMS[currentView] || [] : []);
    for (const keys of Object.values(VIEW_DEEP_LINK_PARAMS)) {
        keys.filter((key) => !own.has(key)).forEach((key) => params.delete(key));
    }

    const next = `${url.pathname}${params.toString() ? `?${params}` : ''}${url.hash}`;
    if (replace) {
        history.replaceState(null, '', next);
    } else {
        history.pushState(null, '', next);
    }
}

/**
 * Set query params on the current URL (null or '' removes one) without reloading.
 * Adds a history entry (so Back undoes it) unless `replace`; does nothing if nothing changes.
 */
export function updateUrlParams(updates, { replace = false } = {}) {
    const url = new URL(window.location.href);
    for (const [key, value] of Object.entries(updates)) {
        if (value == null || value === '') url.searchParams.delete(key);
        else url.searchParams.set(key, String(value));
    }
    if (url.href === window.location.href) return;
    history[replace ? 'replaceState' : 'pushState'](null, '', url.pathname + url.search + url.hash);
}
