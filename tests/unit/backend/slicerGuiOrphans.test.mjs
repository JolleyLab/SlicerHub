import { it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const ageSeconds = { 'old-seat1': 600, 'starting-seat1': 2, 'open-seat1': 600 };

class FakeDocker {
    async listContainers() {
        return Object.entries(ageSeconds).map(([key, age]) => ({
            Names: [`/slicer-gui-${key}`], Labels: {}, State: 'running',
            Created: Math.floor(Date.now() / 1000) - age,
        }));
    }
}

const backendRequire = createRequire(new URL('../../../backend/package.json', import.meta.url));
mock.module(pathToFileURL(backendRequire.resolve('dockerode')).href, { defaultExport: FakeDocker });

const { slicerGuiProvider } = await import('../../../backend/src/sessions/providers/slicerGui.js');
const { beginSession } = await import('../../../backend/src/sessions/leaseRegistry.js');

it("orphans are seats without a session, except one that's still starting", async () => {
    beginSession(slicerGuiProvider.kind, 'open-seat1', { sessionToken: 'token' });
    const orphans = await slicerGuiProvider.listOrphans();
    assert.deepEqual(orphans.map((o) => o.sessionKey), ['old-seat1']);
});
