import { describe, it, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';

// lit-element needs a browser; the page's save logic doesn't, so the element and its templates are stubbed.
class LitElement {
    requestUpdate() {}
    get renderRoot() { return this._renderRoot ?? null; }
}
mock.module(new URL('../../../dev/node_modules/lit-element/lit-element.js', import.meta.url).href, {
    namedExports: { LitElement, html: () => '', css: () => '', svg: () => '', unsafeCSS: () => '' },
});
globalThis.customElements ??= { define() {}, get() {} };
globalThis.window ??= globalThis;
window.location ??= { origin: 'http://localhost:8000', search: '', href: 'http://localhost:8000/' };

const { CasesPage } = await import('../../../dev/pages/cases-page.js');
const { t } = await import('../../../dev/i18n/index.js');
const { VIEWER_KINDS, VIEWER_RELEASE_MODES } = await import('../../../dev/utils/viewerLaunch.js');

/** A page with Full Slicer open on a case file; saves are recorded, not run. */
function fullSlicerPage({ canSave = true } = {}) {
    const page = new CasesPage();
    Object.assign(page, {
        viewerKind: VIEWER_KINDS.SLICER_GUI, showIframe: true, currentAttachmentId: 'a1',
        selectedCaseId: 'c1', _viewerOpenId: 7, _viewerSeatId: 1,
    });
    page.canSaveToOpenCase = () => canSave;
    page.saves = [];
    page.saveCurrentScene = (mode) => {
        page.saves.push(mode);
        return new Promise((resolve) => { page.finishSave = resolve; });
    };
    return page;
}
const notice = (page) => page.viewerNotice?.message ?? null;
const seat = (saveAsks, count = 0) => ({ saveAsks, seatWork: { count, files: [] } });

describe('Save Data in Full Slicer (_answerSlicerSaves)', () => {
    afterEach(() => mock.timers.reset());
    beforeEach(() => mock.timers.enable({ apis: ['setTimeout'] }));

    it('only notes where the seat stands on the first read, so an earlier Save Data is not replayed', () => {
        const page = fullSlicerPage();
        page._answerSlicerSaves(seat(3, 2));
        assert.deepEqual([page.saves, notice(page)], [[], null]);
    });

    it('saves to the case when the count goes up, once while that save is asked for', async () => {
        const page = fullSlicerPage();
        page._answerSlicerSaves(seat(0));
        page._answerSlicerSaves(seat(1));
        page._answerSlicerSaves(seat(2)); // e.g. its name question is still open
        assert.deepEqual(page.saves, ['overwrite']);
        page.finishSave(true);
        await new Promise((r) => setImmediate(r));
        page._answerSlicerSaves(seat(3));
        assert.deepEqual(page.saves, ['overwrite', 'overwrite']);
    });

    it('says so instead of saving when the case is read only', () => {
        const page = fullSlicerPage({ canSave: false });
        page._answerSlicerSaves(seat(0));
        page._answerSlicerSaves(seat(1));
        assert.deepEqual([page.saves, notice(page)], [[], t('files.slicerSaveNotAllowed')]);
    });

    it('says a save is already running rather than starting another', () => {
        const page = fullSlicerPage();
        page._backgroundSave = { viewer: { kind: VIEWER_KINDS.SLICER_GUI, openId: 7 }, error: null };
        page._answerSlicerSaves(seat(0));
        page._answerSlicerSaves(seat(1));
        assert.deepEqual([page.saves, notice(page)], [[], t('files.saveAlreadyRunning')]);
    });

    it('a new file in the seat folder gets the "not in the case" notice; an unknown read changes nothing', () => {
        const page = fullSlicerPage();
        page._answerSlicerSaves(seat(0, 1));
        page._answerSlicerSaves({ saveAsks: null, seatWork: null });
        assert.equal(notice(page), null);
        page._answerSlicerSaves(seat(0, 2));
        assert.deepEqual([page.saves, notice(page)], [[], t('files.slicerSavedInSeat')]);
    });

    it('answers for a read-only viewer too, though nothing it holds counts as unsaved', async () => {
        const page = fullSlicerPage({ canSave: false });
        const realFetch = globalThis.fetch;
        let asks = 0;
        globalThis.fetch = async () => new Response(JSON.stringify({ sceneModified: true, saveAsks: asks, seatWork: { count: 0, files: [] } }));
        try {
            assert.equal(await page._readFullSlicerUnsaved(), null);
            asks = 1;
            assert.equal(await page._readFullSlicerUnsaved(), null);
            assert.equal(notice(page), t('files.slicerSaveNotAllowed'));
        } finally {
            globalThis.fetch = realFetch;
        }
    });

    it('ignores an answer that arrives after the viewer moved on', async () => {
        const page = fullSlicerPage();
        const earlier = { sceneModified: false, seatWork: null, saveAsks: 0 };
        page._seatUnsavedState = earlier;
        const realFetch = globalThis.fetch;
        globalThis.fetch = async () => {
            page._viewerOpenId = 8;
            return new Response(JSON.stringify({ sceneModified: true, saveAsks: 0, seatWork: { count: 0, files: [] } }));
        };
        try {
            assert.equal(await page._readFullSlicerUnsaved(), null);
            assert.equal(page._seatUnsavedState, earlier);
            assert.equal(page._slicerSavesSeen, undefined);
        } finally {
            globalThis.fetch = realFetch;
        }
    });
});

describe('Ctrl/Cmd+S (_saveFromShortcut)', () => {
    afterEach(() => mock.timers.reset());
    beforeEach(() => mock.timers.enable({ apis: ['setTimeout'] }));

    it('does what the header Save does', () => {
        const page = fullSlicerPage();
        page._saveFromShortcut();
        assert.deepEqual([page.saves, notice(page)], [['overwrite'], null]);
    });

    it('does nothing while the viewer is still loading', () => {
        const page = fullSlicerPage();
        page.viewerLoading = true;
        page._saveFromShortcut();
        assert.deepEqual([page.saves, notice(page)], [[], null]);
    });

    it('says why not when read only, or when a save is running', () => {
        const readOnly = fullSlicerPage({ canSave: false });
        readOnly._saveFromShortcut();
        assert.deepEqual([readOnly.saves, notice(readOnly)], [[], t('files.readOnlyCase')]);

        const saving = fullSlicerPage();
        saving.isSavingScene = true;
        saving._saveFromShortcut();
        assert.deepEqual([saving.saves, notice(saving)], [[], t('files.saveAlreadyRunning')]);
    });

    it("comes from the viewer's frame as a message, from that frame only", () => {
        const page = fullSlicerPage();
        const frame = {};
        page._renderRoot = { querySelector: (sel) => (sel === '.viewer-iframe' ? { contentWindow: frame } : null) };
        const send = (source, origin = window.location.origin) =>
            page._handleViewerMessage({ origin, source, data: { type: 'slicer-viewer-save' } });
        send({});
        send(frame, 'http://elsewhere.test');
        assert.deepEqual(page.saves, []);
        send(frame);
        assert.deepEqual(page.saves, ['overwrite']);
        assert.equal(page.hasUnsavedChanges, false); // a save request, not input
    });
});

describe('the notice over the viewer (showViewerNotice)', () => {
    afterEach(() => mock.timers.reset());
    beforeEach(() => mock.timers.enable({ apis: ['setTimeout'] }));

    it('goes after 4 s, an error after 8 s, and a sticky one stays until replaced (3 min at most)', () => {
        const page = new CasesPage();
        page.showViewerNotice('Saved');
        mock.timers.tick(3999);
        assert.equal(notice(page), 'Saved');
        mock.timers.tick(1);
        assert.equal(notice(page), null);

        page.showViewerNotice('Failed', { error: true });
        mock.timers.tick(7999);
        assert.deepEqual(page.viewerNotice, { message: 'Failed', error: true });
        mock.timers.tick(1);
        assert.equal(notice(page), null);

        page.showViewerNotice('Saving…', { sticky: true });
        mock.timers.tick(60 * 1000);
        assert.equal(notice(page), 'Saving…');
        page.showViewerNotice('Saved'); // replaces it, with its own 4 s
        mock.timers.tick(4000);
        assert.equal(notice(page), null);

        page.showViewerNotice('Saving…', { sticky: true });
        mock.timers.tick(3 * 60 * 1000);
        assert.equal(notice(page), null);
    });

    it('an empty message clears it', () => {
        const page = new CasesPage();
        page.showViewerNotice('Saved');
        page.showViewerNotice(null);
        assert.equal(page.viewerNotice, null);
    });
});

describe('the close question lists seat files (_seatWorkText)', () => {
    it('marks a case file saved over in Slicer, and counts the rest', () => {
        const page = new CasesPage();
        const files = [{ name: 'heart.mrb', changedCopy: true }, { name: 'notes.txt', changedCopy: false }];
        assert.equal(page._seatWorkText({ count: 2, files }), `${t('files.unsavedChangedCopy', { name: 'heart.mrb' })}, notes.txt`);
        assert.equal(page._seatWorkText({ count: 4, files }),
            t('files.unsavedSeatFilesMore', { names: `${t('files.unsavedChangedCopy', { name: 'heart.mrb' })}, notes.txt`, count: 2 }));
    });
});

describe('Discard & Close (_doCloseViewer)', () => {
    let realFetch;
    beforeEach(() => { realFetch = globalThis.fetch; });
    afterEach(() => { globalThis.fetch = realFetch; });

    /** Close after Discard, the backend answering the discard with `status`; the release mode used. */
    async function discardAnswered(status) {
        const page = fullSlicerPage();
        Object.assign(page, { _viewerSessionToken: 'tok', _discardOnClose: true });
        const released = [];
        page._releaseViewerSession = async (token, seatId, mode) => { released.push([token, seatId, mode]); };
        globalThis.fetch = async () => new Response(JSON.stringify(status === 200 ? { reset: true } : { error: { message: 'x' } }), { status });
        await page._doCloseViewer();
        return released;
    }

    it('keeps the cleared seat warm', async () => {
        assert.deepEqual(await discardAnswered(200), [['tok', 1, VIEWER_RELEASE_MODES.SOFT]]);
    });

    it('stops a seat that could not be cleared, which empties it all the same', async () => {
        assert.deepEqual(await discardAnswered(500), [['tok', 1, VIEWER_RELEASE_MODES.HARD]]);
    });

    it('leaves a seat that is still saving (409) to finish, rather than stopping it mid-save', async () => {
        assert.deepEqual(await discardAnswered(409), [['tok', 1, VIEWER_RELEASE_MODES.SOFT]]);
    });
});
