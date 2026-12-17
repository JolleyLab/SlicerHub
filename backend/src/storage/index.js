import localStorage from './localStorage.js';

const requested = (process.env.STORAGE_BACKEND || 'local').trim().toLowerCase();

let activeStorage = localStorage;

if (requested === 'object') {
    // To implement: an adapter for the contract in contract.js. Azure Blob has no S3 endpoint, so it
    // needs its own; one S3 adapter covers AWS S3, MinIO and similar.
    // Plan, settings and what else reads local disk: docs/files-and-uploads.md.
    console.warn(
        'STORAGE_BACKEND=object is not implemented yet; falling back to local disk.'
    );
}

export default activeStorage;
export { requested as storageBackend };
