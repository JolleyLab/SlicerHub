import Docker from 'dockerode';
import { SESSION_KINDS } from '../kinds.js';
import { getSession } from '../leaseRegistry.js';
import {
    slicerGuiContainerNameFromSessionKey,
    parseSlicerGuiSessionKey
} from '../../slicerGui/paths.js';
import { removeUnchangedCopies } from '../../slicerGui/stageFile.js';
import { clearSeatRequests } from '../../slicerGui/seatRequests.js';
import { reconcileSeatNetworks, removeSeatNetwork } from '../../slicerGui/seatNetwork.js';

const docker = new Docker({
    socketPath: process.env.DOCKER_HOST?.replace('unix://', '') || '/var/run/docker.sock'
});

/** A new container gets its session only once Docker has started it: not an orphan before that. */
const ORPHAN_GRACE_MS = 60 * 1000;

async function removeIfExists(containerName) {
    try {
        const container = docker.getContainer(containerName);
        await container.remove({ force: true });
    } catch (err) {
        if (err.statusCode !== 404) {
            throw err;
        }
    }
}

export async function listPerUserSlicerGuiContainers() {
    const containers = await docker.listContainers({ all: true });
    return containers
        .filter((item) => {
            const name = (item.Names?.[0] || '').replace(/^\//, '');
            return name.startsWith('slicer-gui-') && name !== 'slicer-gui';
        })
        .map((item) => {
            const name = (item.Names?.[0] || '').replace(/^\//, '');
            const labelUser = item.Labels?.['slicer-gui-user'];
            const labelSeat = item.Labels?.['slicer-gui-seat'];
            let sessionKey;
            if (labelUser && labelSeat) {
                sessionKey = `${labelUser}-seat${labelSeat}`;
            } else if (labelUser) {
                sessionKey = labelUser;
            } else {
                sessionKey = name.slice('slicer-gui-'.length);
            }
            let seatId = null;
            try {
                seatId = parseSlicerGuiSessionKey(sessionKey).seatId;
            } catch {
                seatId = null;
            }
            return {
                sessionKey,
                containerName: name,
                state: item.State,
                createdAt: item.Created * 1000,
                seatId
            };
        });
}

export async function stopSlicerGuiContainer({ sessionKey }) {
    const containerName = slicerGuiContainerNameFromSessionKey(sessionKey);
    await removeIfExists(containerName);
    try {
        const { userId, seatId, legacy } = parseSlicerGuiSessionKey(sessionKey);
        if (!legacy) {
            clearSeatRequests(userId, seatId); // ends a request still waiting
            removeUnchangedCopies(userId, seatId);
        }
    } catch (err) {
        console.warn(`Full Slicer: couldn't remove file copies of ${containerName}:`, err.code || err.message);
    }
    await removeSeatNetwork(containerName);
    return { stopped: true, containerName };
}

export async function stopAllPerUserSlicerGuiContainers() {
    const running = await listPerUserSlicerGuiContainers();
    for (const { sessionKey } of running) {
        try {
            await stopSlicerGuiContainer({ sessionKey });
        } catch (err) {
            console.warn(`Failed to stop Full Slicer session ${sessionKey}:`, err.message);
        }
    }
}

export const slicerGuiProvider = {
    kind: SESSION_KINDS.SLICER_GUI,
    async stop({ sessionKey }) {
        return stopSlicerGuiContainer({ sessionKey });
    },
    async listOrphans() {
        const running = await listPerUserSlicerGuiContainers();
        return running.filter(({ sessionKey, createdAt }) => Date.now() - createdAt > ORPHAN_GRACE_MS
            && !getSession(SESSION_KINDS.SLICER_GUI, sessionKey));
    },
    /** Seat networks left behind by a failed start, and peers dropped by a container recreate. */
    async reconcile() {
        await reconcileSeatNetworks();
    }
};
