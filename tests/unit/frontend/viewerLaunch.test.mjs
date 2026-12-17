import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
    VIEWER_KINDS,
    getViewerSessionEndpoints,
    buildViewerStopBody,
    buildSlicerGuiLoaderUrl,
    buildSlicerWebUrl,
} from '../../../dev/utils/viewerLaunch.js';

describe('buildSlicerWebUrl', () => {
    it("passes a workflow's extensions and start module", () => {
        const url = buildSlicerWebUrl({ channel: 'latest', extensions: ['SlicerHeart', 'SlicerRT'], module: 'SimplifiedViewer' });
        assert.equal(url, '/slicerweb/latest/?layout=FourUp&extensions=SlicerHeart,SlicerRT&module=SimplifiedViewer&sample=');
    });
    it('with no workflow, starts with no extensions and no module', () => {
        assert.equal(buildSlicerWebUrl({ sha: 'abcdef123456' }), '/slicerweb/stable/?layout=FourUp&sample=&v=abcdef12');
    });
});

const BASE = 'http://example.com';

describe('getViewerSessionEndpoints: a Full Slicer seat opened from a case', () => {
    it('heartbeat, stop and status point at /api/cases', () => {
        assert.deepEqual(getViewerSessionEndpoints({ apiUrl: BASE }), {
            heartbeatUrl: `${BASE}/api/cases/full-slicer-heartbeat`,
            stopUrl: `${BASE}/api/cases/full-slicer-stop`,
            statusUrl: `${BASE}/api/cases/full-slicer-status`,
        });
    });
});

describe('buildViewerStopBody', () => {
    it('soft-releases a Full Slicer seat by default, with its seat', () => {
        assert.deepEqual(
            buildViewerStopBody({ kind: VIEWER_KINDS.SLICER_GUI, sessionToken: 't', seatId: '2' }),
            { sessionToken: 't', seatId: 2, mode: 'soft' },
        );
    });
});

describe('buildSlicerGuiLoaderUrl', () => {
    it('carries the seat and file, and nothing from the removed project or share viewers', () => {
        const url = new URL(buildSlicerGuiLoaderUrl({
            fileId: 'f1', sessionToken: 't', seatId: 2, embed: true, baseHref: `${BASE}/cases`,
        }));
        assert.equal(url.origin + url.pathname, `${BASE}/slicer-gui-loader.html`);
        assert.equal(url.searchParams.get('fileId'), 'f1');
        assert.equal(url.searchParams.get('seatId'), '2');
        assert.equal(url.searchParams.get('embed'), '1');
        for (const gone of ['projectId', 'shareToken', 'sessionScope']) assert.equal(url.searchParams.has(gone), false);
    });

    it("puts the seat's VNC password in the fragment, never the query", () => {
        const url = new URL(buildSlicerGuiLoaderUrl({
            fileId: 'f1', vncPassword: 'pw/+=x', embed: true, baseHref: `${BASE}/cases`,
        }));
        assert.equal(new URLSearchParams(url.hash.slice(1)).get('vncPassword'), 'pw/+=x');
        assert.equal(url.search.includes('pw'), false);
    });
});

describe('viewers', () => {
    it('only Full Slicer and SlicerWeb are left', () => {
        assert.deepEqual(Object.values(VIEWER_KINDS).sort(), ['slicer-gui', 'slicerweb']);
    });
});
