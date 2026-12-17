import Docker from 'dockerode';

/**
 * One Docker network per Full Slicer seat, shared only with the containers that must reach it:
 * nginx (proxies the owner's browser to noVNC) and the backend (checks the seat is ready).
 * Docker drops traffic between bridge networks, so a seat's Python console can't reach another
 * person's seat. Internet access is unchanged (an ordinary bridge).
 */
const docker = new Docker({
    socketPath: process.env.DOCKER_HOST?.replace('unix://', '') || '/var/run/docker.sock'
});

const NETWORK_LABEL = 'slicer-gui-seat-network';
const NETWORK_SUFFIX = '-net';
/** Containers joined to every seat network (compose container names). */
const PEERS = (process.env.SLICER_GUI_SEAT_PEERS || 'nginx,backend')
    .split(',').map((name) => name.trim()).filter(Boolean);
/** Each seat takes a /28 from this pool; Docker's default pools run out after about 30 networks. */
const SUBNET_POOL = process.env.SLICER_GUI_SEAT_SUBNET_POOL || '10.213.0.0/16';
const SUBNET_BITS = 28;
const CREATE_ATTEMPTS = 5;
const PEER_GW_PRIORITY = -100;
/** Reconcile leaves a seat network this recently created or ensured alone: its container may be about to start. */
const ORPHAN_GRACE_MS = 2 * 60 * 1000;
/** Seat network name → when ensureSeatNetwork last ran for it (a reused network's Created is old). */
const lastEnsured = new Map();

export function seatNetworkName(containerName) {
    return `${containerName}${NETWORK_SUFFIX}`;
}

function ipToNumber(ip) {
    return ip.split('.').reduce((acc, octet) => acc * 256 + Number(octet), 0);
}

function numberToIp(n) {
    return [24, 16, 8, 0].map((shift) => Math.floor(n / 2 ** shift) % 256).join('.');
}

/** [first, last] address numbers of an IPv4 CIDR, or null (IPv6, malformed). */
function cidrRange(cidr) {
    const match = /^(\d+\.\d+\.\d+\.\d+)\/(\d+)$/.exec(cidr || '');
    if (!match) return null;
    const size = 2 ** (32 - Number(match[2]));
    const first = Math.floor(ipToNumber(match[1]) / size) * size;
    return [first, first + size - 1];
}

/** The pool's /28 subnets that don't overlap any CIDR in `used`, lowest first. */
export function* freeSubnets(pool, used = []) {
    const [address, bits] = pool.split('/');
    const base = ipToNumber(address);
    const size = 2 ** (32 - SUBNET_BITS);
    const taken = used.map(cidrRange).filter(Boolean);
    for (let i = 0; i < 2 ** (SUBNET_BITS - Number(bits)); i += 1) {
        const first = base + i * size;
        const last = first + size - 1;
        if (!taken.some(([a, b]) => first <= b && a <= last)) {
            yield `${numberToIp(first)}/${SUBNET_BITS}`;
        }
    }
}

async function inspectNetwork(name) {
    try {
        return await docker.getNetwork(name).inspect();
    } catch (err) {
        if (err.statusCode === 404) return null;
        throw err;
    }
}

function listSeatNetworks() {
    return docker.listNetworks({ filters: { label: [NETWORK_LABEL] } });
}

async function createSeatNetwork(name) {
    const tried = [];
    let lastError = null;
    for (let attempt = 0; attempt < CREATE_ATTEMPTS; attempt += 1) {
        // Every network's subnets, not just seats': another compose project may use the pool.
        const used = (await docker.listNetworks())
            .flatMap((n) => (n.IPAM?.Config || []).map((c) => c.Subnet));
        const subnet = freeSubnets(SUBNET_POOL, [...used, ...tried]).next().value;
        if (!subnet) {
            throw lastError || new Error(`No free Full Slicer seat subnets left in ${SUBNET_POOL}`);
        }
        try {
            await docker.createNetwork({
                Name: name,
                Driver: 'bridge',
                Labels: { [NETWORK_LABEL]: 'true' },
                IPAM: { Config: [{ Subnet: subnet }] }
            });
            return await docker.getNetwork(name).inspect();
        } catch (err) {
            // 409: another request created this seat's network first.
            if (err.statusCode === 409) return docker.getNetwork(name).inspect();
            // Otherwise the subnet was most likely taken meanwhile (or overlaps a host network).
            tried.push(subnet);
            lastError = err;
        }
    }
    throw lastError;
}

async function connectPeers(network) {
    const attached = new Set(Object.values(network.Containers || {}).map((c) => c.Name));
    for (const peer of PEERS) {
        if (attached.has(peer)) continue;
        try {
            // Low gateway priority: the peer's default route (and the address Docker's DNS
            // gives for it) stays on its compose networks, not this seat's bridge.
            await docker.getNetwork(network.Name).connect({
                Container: peer,
                EndpointConfig: { GwPriority: PEER_GW_PRIORITY }
            });
        } catch (err) {
            // 403/409: already connected (a concurrent request got there first).
            if (err.statusCode !== 403 && err.statusCode !== 409) {
                console.warn(`Full Slicer: couldn't connect ${peer} to ${network.Name}:`, err.message);
            }
        }
    }
}

/** Create the seat's network if needed and make sure nginx and the backend are on it. */
export async function ensureSeatNetwork(containerName) {
    const name = seatNetworkName(containerName);
    lastEnsured.set(name, Date.now());
    const network = await inspectNetwork(name) || await createSeatNetwork(name);
    await connectPeers(network);
    return name;
}

/** Remove the seat's network (call after its container is gone). */
export async function removeSeatNetwork(containerName) {
    lastEnsured.delete(seatNetworkName(containerName));
    const network = docker.getNetwork(seatNetworkName(containerName));
    for (const peer of PEERS) {
        await network.disconnect({ Container: peer, Force: true }).catch(() => {});
    }
    try {
        await network.remove();
    } catch (err) {
        if (err.statusCode !== 404) {
            console.warn(`Full Slicer: couldn't remove ${seatNetworkName(containerName)}:`, err.message);
        }
    }
}

async function containerExists(name) {
    try {
        await docker.getContainer(name).inspect();
        return true;
    } catch (err) {
        if (err.statusCode === 404) return false;
        throw err;
    }
}

/**
 * Remove seat networks whose container is gone, and reconnect nginx and the backend to the rest
 * (recreating either container drops the networks the backend attached at runtime).
 */
export async function reconcileSeatNetworks({ now = Date.now() } = {}) {
    for (const item of await listSeatNetworks()) {
        const containerName = item.Name.slice(0, -NETWORK_SUFFIX.length);
        if (await containerExists(containerName)) {
            const network = await inspectNetwork(item.Name);
            if (network) await connectPeers(network);
        } else if (now - Math.max(Date.parse(item.Created), lastEnsured.get(item.Name) || 0)
            > ORPHAN_GRACE_MS) {
            await removeSeatNetwork(containerName);
        }
    }
}
