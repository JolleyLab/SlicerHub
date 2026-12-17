# SlicerHub (slicer-web)

Web platform for reviewing and collaborating on medical imaging cases: cases with files, comments and people, opened in the in-browser SlicerWeb viewer or in a full 3D Slicer desktop on a GPU.

## License

Source code is BSD-3-Clause (`LICENSE`). The Full Slicer GPU image builds on NVIDIA CUDA images with their own terms; those and other third-party notices are in [licenses/README.md](licenses/README.md).

## Setup

See **[DEPLOYMENT.md](DEPLOYMENT.md)**, which covers a fresh install (local or server), updating and rolling back. The short version for local development:

```bash
node scripts/bootstrap.mjs
```

## Testing

Unit tests for the backend and the frontend (`dev/`) use Node's built-in test runner (Node 22+):

```bash
cd tests && npm test
```

`npm test` in `dev/` runs the same suite.

## Frontend

The frontend in `dev/` is Lit web components, served unbundled by nginx in the `frontend` container (`dev/nginx.conf`), behind the main nginx. Source edits show when you refresh the page. To check its dependencies' licenses, run `npm run licenses:check` in `dev/`. When you add a dependency, also add it to the import map in `dev/index.html`, then run `docker compose up -d --build frontend`. Import maps need Chrome or Edge 89, Firefox 108 or Safari 16.4, or newer.

## Translations

User-visible text never goes inline; console and ops messages stay at their call sites.

- **Frontend:** `dev/i18n/locales/en.js`, read with `t('cases.noMatch', { query })` (`dev/i18n/index.js`). `setLocaleMessages()` deep-merges a brand or language pack.
- **Backend:** `backend/src/i18n/locales/en.js`, for API errors, logs and other clients (English only): `throw ValidationError.fromKey('workflow.icon_type', vars)` or `new ValidationError(msg(key), null, key)`.
- **API errors in the browser:** the backend sends `error.message` plus, for keyed errors, `error.key` and `error.vars`. The SPA shows its own text from the `api` section of `dev/i18n/locales/en.js` (`apiErrorText()` in `dev/services/apiResponse.js`) and falls back to the server's message, so a new language only touches `dev/i18n`. A `field` var is itself a key (`workflow.fields.name`), translated on each side. Add new keys to both catalogs; so far `workflows`, `validation` and `owned_doc` have moved over.

## Documentation

| Topic | Where |
|---|---|
| Install, update, roll back | [DEPLOYMENT.md](DEPLOYMENT.md) |
| Sign-in, sessions, procedure mode, case access | [docs/auth.md](docs/auth.md) |
| Case files, uploads, SlicerWeb, `.mcs` files | [docs/files-and-uploads.md](docs/files-and-uploads.md) |
| Workflows (viewer setups per case) | [docs/workflows-design.md](docs/workflows-design.md) |
| Secrets | [docs/secrets-management.md](docs/secrets-management.md) |
| Hosting today and in the cloud | [docs/hosting.md](docs/hosting.md) |
| Full Slicer images, seats, add-ons | [slicer-gui-gpu/README.md](slicer-gui-gpu/README.md) |
| Open cleanup items | [docs/cleanup-follow-ups.md](docs/cleanup-follow-ups.md) |

Folders with their own README: `certs/` (corporate CA certificates) and `licenses/` (third-party notices).
