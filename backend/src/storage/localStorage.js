import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { pipeline } from 'stream/promises';
import { CASE_KEY_PREFIX, AVATAR_KEY_PREFIX, WORKFLOW_ICON_KEY_PREFIX, ALLOWED_KEY_ROOTS } from './contract.js';

class LocalStorage {
    get backend() {
        return 'local';
    }

    relativeDbPathForCase(caseId, fileName) {
        return `${CASE_KEY_PREFIX}/${String(caseId)}/${path.basename(fileName)}`;
    }

    avatarKeyForSub(kcSub, ext) {
        const safe = kcSub.replace(/[^a-zA-Z0-9_-]/g, '_');
        return `${AVATAR_KEY_PREFIX}/${safe}.${ext}`;
    }

    workflowIconKey(workflowId, version, ext) {
        const safe = (s) => String(s).replace(/[^a-z0-9]/gi, '');
        return `${WORKFLOW_ICON_KEY_PREFIX}/${safe(workflowId)}-${safe(version)}.${safe(ext)}`;
    }

    normalizeKey(filePath) {
        return String(filePath || '').replace(/\\/g, '/').replace(/^\/+/, '');
    }

    resolvePath(key) {
        const normalized = this.normalizeKey(key);
        const valid = ALLOWED_KEY_ROOTS.some(root => normalized.startsWith(`${root}/`));
        if (!valid || normalized.includes('..')) {
            throw new Error('Invalid storage key');
        }
        return normalized;
    }

    async exists(key) {
        const resolved = this.resolvePath(key);
        return !!resolved && fs.existsSync(resolved);
    }

    async write({ key, buffer, contentType }) {
        const resolved = this.resolvePath(key);
        fs.mkdirSync(path.dirname(resolved), { recursive: true });
        fs.writeFileSync(resolved, buffer);
        return { key: this.normalizeKey(key), bytes: buffer.length, contentType };
    }

    /** Written beside the key first, so a failed or partial write never shows at the key. */
    async writeStream({ key, stream, contentType }) {
        const resolved = this.resolvePath(key);
        fs.mkdirSync(path.dirname(resolved), { recursive: true });
        const partial = `${resolved}.${crypto.randomUUID()}.partial`;
        try {
            await pipeline(stream, fs.createWriteStream(partial, { flags: 'wx' }));
            const { size } = fs.statSync(partial);
            fs.renameSync(partial, resolved);
            return { key: this.normalizeKey(key), bytes: size, contentType };
        } finally {
            fs.rmSync(partial, { force: true });
        }
    }

    /** Rejects if the file can't be opened (ENOENT: missing). */
    async openReadStream(key) {
        const file = await fs.promises.open(this.resolvePath(key), 'r');
        const stream = file.createReadStream();
        // A stream error nobody listens for would end the whole process.
        stream.on('error', (err) => console.error('[storage] read failed:', err.code || err.message));
        return stream;
    }

    async stat(key) {
        const resolved = this.resolvePath(key);
        const info = fs.statSync(resolved);
        return { size: info.size };
    }

    /**
     * Local disk: no presigned URLs. An object backend would return HTTPS URLs.
     */
    async getPresignedReadUrl() {
        return null;
    }

    /** Throws if the file is still there afterwards; one already gone is fine. */
    async delete(key) {
        const resolved = this.resolvePath(key);
        fs.rmSync(resolved, { force: true });
        // @tus/file-store keeps an upload's details, its original name included, beside the file.
        fs.rmSync(`${resolved}.json`, { force: true });
    }

    /**
     * Returns all keys whose path starts with the given prefix.
     * An object store implements this with a prefix list/query; local disk walks the directory.
     */
    async listByPrefix(prefix) {
        const normalized = this.normalizeKey(prefix);
        const dir = path.dirname(normalized);
        const base = path.basename(normalized);
        if (!fs.existsSync(dir)) return [];
        return fs.readdirSync(dir)
            .filter(f => f.startsWith(base))
            .map(f => `${dir}/${f}`);
    }
}

export default new LocalStorage();
