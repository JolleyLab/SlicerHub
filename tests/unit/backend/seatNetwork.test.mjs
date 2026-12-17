import { describe, it, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

// Each Full Slicer seat gets its own Docker network shared only with nginx and the backend.
// An in-memory Docker stands in for the daemon.
const networks = new Map();
const containers = new Set();
let failSubnets = new Set();

function dockerError(statusCode, message) {
    return Object.assign(new Error(message), { statusCode });
}

class FakeDocker {
    async listNetworks({ filters } = {}) {
        const [label] = filters?.label || [];
        return [...networks.values()].filter((n) => !label || n.Labels?.[label]);
    }

    async createNetwork({ Name, Labels, IPAM }) {
        if (networks.has(Name)) throw dockerError(409, 'already exists');
        const subnet = IPAM.Config[0].Subnet;
        if (failSubnets.has(subnet)) throw dockerError(403, 'Pool overlaps');
        if ([...networks.values()].some((n) => n.IPAM.Config[0].Subnet === subnet)) {
            throw dockerError(403, 'Pool overlaps');
        }
        networks.set(Name, {
            Name, Labels, IPAM, Containers: {}, Created: new Date().toISOString(),
        });
    }

    getNetwork(name) {
        const find = () => {
            const n = networks.get(name);
            if (!n) throw dockerError(404, 'no such network');
            return n;
        };
        return {
            inspect: async () => structuredClone(find()),
            connect: async ({ Container, EndpointConfig }) => {
                const n = find();
                if (n.Containers[Container]) throw dockerError(403, 'already connected');
                n.Containers[Container] = { Name: Container, GwPriority: EndpointConfig?.GwPriority ?? 0 };
            },
            disconnect: async ({ Container }) => {
                const n = find();
                if (!n.Containers[Container]) throw dockerError(404, 'not connected');
                delete n.Containers[Container];
            },
            remove: async () => {
                const n = find();
                if (Object.keys(n.Containers).length) throw dockerError(403, 'has active endpoints');
                networks.delete(name);
            },
        };
    }

    getContainer(name) {
        return {
            inspect: async () => {
                if (!containers.has(name)) throw dockerError(404, 'no such container');
                return { Name: name };
            },
        };
    }
}

const backendRequire = createRequire(new URL('../../../backend/package.json', import.meta.url));
mock.module(pathToFileURL(backendRequire.resolve('dockerode')).href, { defaultExport: FakeDocker });

const {
    seatNetworkName, freeSubnets, ensureSeatNetwork, removeSeatNetwork, reconcileSeatNetworks,
} = await import('../../../backend/src/slicerGui/seatNetwork.js');

const SEAT = 'slicer-gui-7-seat1';
const OTHER = 'slicer-gui-8-seat1';
const subnetOf = (container) => networks.get(seatNetworkName(container)).IPAM.Config[0].Subnet;
const peersOf = (container) => Object.keys(networks.get(seatNetworkName(container)).Containers).sort();

beforeEach(() => {
    networks.clear();
    containers.clear();
    failSubnets = new Set();
});

describe('freeSubnets', () => {
    it('hands out /28s from the pool, skipping used ones', () => {
        const free = freeSubnets('10.213.0.0/16', ['10.213.0.0/28', '10.213.0.32/28']);
        assert.deepEqual([free.next().value, free.next().value, free.next().value],
            ['10.213.0.16/28', '10.213.0.48/28', '10.213.0.64/28']);
    });

    it('skips /28s that overlap a larger used subnet', () => {
        const free = freeSubnets('10.213.0.0/16', ['10.213.0.0/24', '172.18.0.0/16', 'fd00::/64']);
        assert.equal(free.next().value, '10.213.1.0/28');
    });

    it('stops at the end of the pool', () => {
        assert.deepEqual([...freeSubnets('10.213.0.0/27')], ['10.213.0.0/28', '10.213.0.16/28']);
    });
});

describe('ensureSeatNetwork', () => {
    it('gives each seat its own network and subnet, joined by nginx and the backend only', async () => {
        assert.equal(await ensureSeatNetwork(SEAT), `${SEAT}-net`);
        await ensureSeatNetwork(OTHER);
        assert.notEqual(subnetOf(SEAT), subnetOf(OTHER));
        assert.deepEqual(peersOf(SEAT), ['backend', 'nginx']);
        assert.deepEqual(peersOf(OTHER), ['backend', 'nginx']);
    });

    it('reuses an existing network and reconnects a peer that dropped off', async () => {
        await ensureSeatNetwork(SEAT);
        const subnet = subnetOf(SEAT);
        delete networks.get(`${SEAT}-net`).Containers.nginx; // nginx was recreated
        await ensureSeatNetwork(SEAT);
        assert.equal(subnetOf(SEAT), subnet);
        assert.deepEqual(peersOf(SEAT), ['backend', 'nginx']);
    });

    it("connects peers with a low gateway priority, so the seat bridge isn't their default route", async () => {
        await ensureSeatNetwork(SEAT);
        const { Containers } = networks.get(`${SEAT}-net`);
        assert.ok(Containers.nginx.GwPriority < 0 && Containers.backend.GwPriority < 0);
    });

    it("avoids subnets other projects' networks already use", async () => {
        networks.set('other-project_default', {
            Name: 'other-project_default', Labels: {}, Containers: {},
            IPAM: { Config: [{ Subnet: '10.213.0.0/24' }] },
        });
        await ensureSeatNetwork(SEAT);
        assert.equal(subnetOf(SEAT), '10.213.1.0/28');
    });

    it('moves on to the next subnet when one is refused', async () => {
        failSubnets = new Set(['10.213.0.0/28']);
        await ensureSeatNetwork(SEAT);
        assert.equal(subnetOf(SEAT), '10.213.0.16/28');
    });
});

describe('removeSeatNetwork', () => {
    it('disconnects the peers and removes the network; a missing one is fine', async () => {
        await ensureSeatNetwork(SEAT);
        await removeSeatNetwork(SEAT);
        assert.equal(networks.has(`${SEAT}-net`), false);
        await removeSeatNetwork(SEAT);
    });
});

describe('reconcileSeatNetworks', () => {
    it('removes networks whose seat is gone, after a grace period, and keeps the rest connected', async () => {
        await ensureSeatNetwork(SEAT);
        await ensureSeatNetwork(OTHER);
        containers.add(SEAT);
        delete networks.get(`${SEAT}-net`).Containers.backend;

        await reconcileSeatNetworks();
        assert.equal(networks.has(`${OTHER}-net`), true, 'a just-created network may be about to get its seat');

        await reconcileSeatNetworks({ now: Date.now() + 5 * 60 * 1000 });
        assert.equal(networks.has(`${OTHER}-net`), false);
        assert.deepEqual(peersOf(SEAT), ['backend', 'nginx']);
    });

    it("keeps an old network a seat start just ensured, though its container isn't there yet", async () => {
        await ensureSeatNetwork(SEAT);
        networks.get(`${SEAT}-net`).Created = new Date(Date.now() - 60 * 60 * 1000).toISOString();
        await ensureSeatNetwork(SEAT); // a start reusing the leftover network
        await reconcileSeatNetworks();
        assert.equal(networks.has(`${SEAT}-net`), true);
    });
});
