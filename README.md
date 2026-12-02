# slicer-web

GPU-enabled web application for file management and medical visualization workflows.

## License

This repository currently includes the existing BSD-3-Clause license in `LICENSE`.

## Runtime Licensing Note (Important)

Some GPU deployment paths use NVIDIA container/runtime components with separate license terms.

- Those runtime terms are separate from this repository's source code license.
- See [`THIRD_PARTY_RUNTIME.md`](THIRD_PARTY_RUNTIME.md) and [`licenses/NVIDIA-NOTICE.md`](licenses/NVIDIA-NOTICE.md) for official NVIDIA license links and GPU image details.

## Setup

See **[DEPLOYMENT.md](DEPLOYMENT.md)**, which covers a fresh install (local or server), updating, and migrating from the Directus version. The short version for local development:

```bash
node scripts/bootstrap.mjs
```

## Testing

GitHub Actions runs both suites below on every pull request and push to `main` (`.github/workflows/tests.yml`).

**Unit tests** for the backend and the frontend (`dev/`) use Node's built-in test runner (Node 22+). They import the backend's and the frontend's packages, which the Docker setup installs only inside the containers, so install them on the host first:

```bash
(cd backend && npm ci) && (cd dev && npm ci)
cd tests && npm test
```

`npm test` in `dev/` runs the same suite.

**Browser smoke tests** (`tests/e2e/`, Playwright) run against a running stack, by default `http://localhost:8000`: signing in through Keycloak, and SlicerWeb's stable and latest channels starting and loading a volume. The sign-in test needs an approved account; without `E2E_USER` and `E2E_PASSWORD` it's skipped.

```bash
cd tests && npm ci && npx playwright install chromium
E2E_USER=you@example.com E2E_PASSWORD=... npm run test:e2e
```

In CI the stack comes up with `docker-compose.ci.yml` on top (no GPU there, so `trame-job` doesn't run), and SlicerWeb is the public build from [Slicer/slicerweb-app](https://github.com/Slicer/slicerweb-app), for both channels.

## Frontend

The frontend in `dev/` is Lit web components, served unbundled by es-dev-server (`npm run serve`) in the `frontend` container behind nginx. To check its dependencies' licenses, run `npm run licenses:check` in `dev/`.
