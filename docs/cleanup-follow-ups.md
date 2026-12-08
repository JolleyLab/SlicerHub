# Cleanup follow-ups

Open items from the November 2026 cleanup pass and license check. Done items are not listed here; see git history.

## Licenses (checked 2026-11-08)

All direct npm dependencies of `backend`, `dev` and `payload-admin` are MIT, ISC, BSD or Apache-2.0. Items to know about:

| What | License | Notes |
|---|---|---|
| `sharp` prebuilt binaries (libvips), in `backend` and via Next.js in `payload-admin` | LGPL-3.0-or-later (dynamically linked) | Fine for an open-source project. In `backend` the package is unused, so removing it also removes the LGPL binaries (see below). |
| `libheif-js` (via `heic-convert`, HEIC avatar upload) | LGPL-3.0 | Used as a library, unmodified: fine. Keep its license notice if the backend is redistributed as an image. |
| `nvidia/cuda:*-cudnn8-devel` (Full Slicer GPU base image) | NVIDIA CUDA/cuDNN EULA (proprietary, redistributable under its terms) | Fine to build from. Before publishing the images, check the EULA's redistribution terms; the smaller `-runtime` image is probably enough. |
| TurboVNC (in the GPU image) | GPL-2.0 | Runs as a separate program (not linked), so it doesn't affect the project's license. |
| Infisical and its Redis 7.4 (RSALv2/SSPLv1) | — | Removed in November 2026 (see secrets-management.md). |
| Keycloak, nginx, Postgres, Mailpit, cloudflared, noVNC, Payload, 3D Slicer | Apache-2.0 / BSD / PostgreSQL / MIT / MPL-2.0 / Slicer (BSD-style) | Fine. |

## Dependencies to remove

- **`es-dev-server` is deprecated.** Its successor is `@web/dev-server` (MIT, same team). Swap when convenient. It also pulls in `intersection-observer` (W3C-20150513, a permissive license), which `npm run licenses:check` in `dev/` rejects; add it to the allow-list or drop it with the swap.
- **Backend:** `sharp` and `pg` aren't imported (Payload's Postgres adapter brings its own `pg`).

## Code

- **Unused frontend messages:** about 56 keys in `dev/i18n/locales/en.js` (mostly settings, files, groups, auth and cases; checked 2026-12-01) have no literal `t('…')` caller. Some may be shown by key from server error codes, so check each before deleting. Keys built at run time (`notifications.*`, `workflows.*`, `api.*`) weren't counted.
- **`dev/index.html` has no viewport meta tag:** phones get the 980 px desktop layout.

## Cookies and privacy notice

SlicerHub sets only sign-in cookies: the session (`token`, `httpOnly`, ends with the session), one per sign-in in progress (`sh_oidc_tx_*`, 30 minutes, path `/api/auth`), and Keycloak's own on `/sso/`. They're strictly necessary for a service the person asked for, which in the EU/UK (and broadly in Canada) means no consent banner or opt-out is required, but they should be listed with their purpose in a privacy or cookie notice. Confirm with the institution's privacy office; not legal advice.

- **Add a cookie list to the privacy notice** (with Keycloak's login events: IP address and client, kept 30 days; see `docs/auth.md`).
- **Keep it that way:** anything that isn't strictly necessary (analytics, preferences) goes in local storage or behind consent, not in a new cookie.
- **Test sign-in on mobile Safari once.** Its tracking prevention caps cookies written by page scripts and blocks third-party ones; ours are first-party and server-set, so they shouldn't be affected. "Block All Cookies" stops any sign-in, ours included.

## Cookies and privacy notice

SlicerHub sets only sign-in cookies: the session (`token`, `httpOnly`, ends with the session), one per sign-in in progress (`sh_oidc_tx_*`, 30 minutes, path `/api/auth`), and Keycloak's own on `/sso/`. They're strictly necessary for a service the person asked for, which in the EU/UK (and broadly in Canada) means no consent banner or opt-out is required, but they should be listed with their purpose in a privacy or cookie notice. Confirm with the institution's privacy office; not legal advice.

- **Add a cookie list to the privacy notice** (with Keycloak's login events: IP address and client, kept 30 days; see `docs/auth.md`).
- **Keep it that way:** anything that isn't strictly necessary (analytics, preferences) goes in local storage or behind consent, not in a new cookie.
- **Test sign-in on mobile Safari once.** Its tracking prevention caps cookies written by page scripts and blocks third-party ones; ours are first-party and server-set, so they shouldn't be affected. "Block All Cookies" stops any sign-in, ours included.

## Cookies and privacy notice

SlicerHub sets only sign-in cookies: the session (`token`, `httpOnly`, ends with the session), one per sign-in in progress (`sh_oidc_tx_*`, 30 minutes, path `/api/auth`), and Keycloak's own on `/sso/`. They're strictly necessary for a service the person asked for, which in the EU/UK (and broadly in Canada) means no consent banner or opt-out is required, but they should be listed with their purpose in a privacy or cookie notice. Confirm with the institution's privacy office; not legal advice.

- **Add a cookie list to the privacy notice** (with Keycloak's login events: IP address and client, kept 30 days; see `docs/auth.md`).
- **Keep it that way:** anything that isn't strictly necessary (analytics, preferences) goes in local storage or behind consent, not in a new cookie.
- **Test sign-in on mobile Safari once.** Its tracking prevention caps cookies written by page scripts and blocks third-party ones; ours are first-party and server-set, so they shouldn't be affected. "Block All Cookies" stops any sign-in, ours included.

## Site announcement banner

Done (not a follow-up): edit it in Payload admin → Globals → Site announcement. It has an on/off switch, the message, a severity, and optional "show from" and "hide after" times for planned maintenance. Signed-in users see it within a minute and can dismiss it for their browser session.

Possible later additions, if wanted:
- show it on the sign-in page too (Keycloak theme), for people who aren't signed in;
- a read-only mode during maintenance.
