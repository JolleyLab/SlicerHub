# Sign-in, sessions and case access

Keycloak owns accounts: sign-in, sign-up, email verification, password reset and change, lockout and (later) MFA and hospital SSO. SlicerHub never sees passwords. It keeps its own session (a cookie plus a row in Payload) and decides access: the approval gate for new accounts, and who can see each case.

## Decisions

| # | Question | Decision |
|---|---|---|
| 1 | What Keycloak does | As much as possible. SlicerHub keeps only what Keycloak can't do: approving new accounts, and case invites. |
| 2 | MFA | Not required during the pilot (decided December 2026), while data is de-identified and users are a small, known group. Revisit when the first of these happens: institutional sign-in is connected; real patient data, or anything that might identify someone, is going in; people outside the pilot group get accounts. Then require it at least for admins and for anyone who signs in with a SlicerHub password. |
| 3 | Session timeouts | 30 min idle, counting only real use; 12 h before the password is asked again (OWASP; NIST SP 800-63B AAL2). |
| 4 | Procedure mode | Up to 24 h (a constant in code); sites may set less. |
| 5 | Sign-out | OIDC RP-initiated logout with `id_token_hint`, plus back-channel logout so a session ended in Keycloak ends in SlicerHub at once. |
| 6 | Event records | Keycloak keeps login events and admin events (without user representations) for 30 days. The app's audit log records only app events. |

## Sign-in and sign-out

The backend runs the OpenID Connect authorization code flow with PKCE (`backend/src/auth/oidc.js`, using `jose`). Keycloak's tokens never reach the browser.

1. A signed-out visit goes to `GET /api/auth/login/start?returnTo=…`, which sets a signed cookie (`state`, `nonce`, PKCE verifier; one per sign-in in progress, `sh_oidc_tx_*`, at most 5) and redirects to Keycloak's page at `/sso/`. The cookie lasts 30 minutes, as long as Keycloak keeps its page usable (`accessCodeLifespanLogin`); change both together.
   - A sign-in that comes back after that (a tab left on Keycloak's page after a sign-out, used much later: Keycloak shows "timed out", restarts from the original request, and the app no longer knows it) is started again once, automatically (`dev/utils/loginRestart.js`); Keycloak completes it from the password just entered. A popup reports the failure to its page instead, since it might have been procedure mode or a password change.
2. Keycloak redirects to `GET /api/auth/callback`. The backend checks `state`, exchanges the code, verifies the ID token (signature, issuer, audience, `nonce`), maps the Keycloak sub, email and roles to a user, and issues the app session. The return path must be relative (no open redirects).
3. **App session:** a JWT in an `httpOnly`, `SameSite=Strict` cookie (`Secure` in production), plus a row in Payload `app-sessions` (`auth/sessionStore.js`) holding the Keycloak session id and the ID token, encrypted with `AUTH_TOKEN_KEY` (`auth/tokenCrypto.js`). Keycloak's access and refresh tokens are not kept.
4. **Sign-out** deletes the row, clears the cookie, and sends the browser to Keycloak's end-session URL with `id_token_hint`. Without the ID token Keycloak asks "Sign out?" instead, so a shared workstation never signs back in silently. Only tokens this server signed can end a session.
5. **Back-channel logout:** Keycloak POSTs a signed `logout_token` to `/api/auth/backchannel-logout` when one of its sessions ends (sign-out elsewhere, an admin, a disabled account); the matching app sessions are deleted. If Payload is down, the logout is held in memory and enforced on the session's next request.
6. **Sign out everywhere** deletes the user's rows and calls Keycloak's "log out user" (which stamps `notBefore`); either is enough.

Every request re-checks the account in Keycloak at most every 5 minutes (`auth/accountRefresh.js`): a disabled or deleted account, a removed role, or a session from before `notBefore` ends access.

**Keycloak behaviour worth knowing**

- "Log out user" sends a back-channel call for only one of the user's sessions; `notBefore` is what ends the others.
- The app doesn't contact Keycloak after sign-in, so Keycloak's own session idles out 30 minutes after sign-in. Re-sign-in therefore usually asks for the password, which is the secure default.

## Accounts

| Flow | How |
|---|---|
| Request access | Keycloak sign-up (first name, last name, email, affiliation, intended use) → verify email → sign in → "Access pending approval". The first `/api/auth/me` creates a review item and notifies reviewers. |
| Approval gate | Using SlicerHub needs the realm role `app-user`. Without it an account can only call `/api/auth/me`, the activity ping, sign-out and its theme preference; everything else is 403 `ACCESS_PENDING`. Approving grants `app-user` (and `app-org-admin` if chosen); rejecting deletes the Keycloak account. Affiliation and intended use are removed 30 days after the decision. |
| Forgot password | On. It needs Keycloak 26.7.2 or later (CVE-2026-18963, a reset without the emailed link); `docker-compose.yml` pins 26.8.3. An admin can also send a reset email from the Keycloak admin console: the user's **Credentials** tab → **Credential Reset** → **Update Password**. |
| Change password | Keycloak's pages. Change password runs Keycloak's update-password action in a popup; procedure mode carries over. |
| Invite a new email | SlicerHub creates the Keycloak account (verify email + set password required), grants `app-user` and the case role, and Keycloak emails a setup link. The invite is accepted at first sign-in. An invite never used expires after `CASE_INVITE_TTL_DAYS` (7), and an account never set up is deleted. |
| Hospital SSO | Add the hospital as a Keycloak identity provider (SAML or OIDC). First-time SSO users go through the same approval gate; a matching verified email links to the existing account. No hospital is configured yet; write the on-site guide with the first one. |

Roles: `app-admin` (site admin), `app-org-admin` (registrations and groups), `app-user`. Realm and client settings are code in `scripts/setup-keycloak.mjs` (`--settings-only` applies them without rotating the client secret, and bootstrap runs it that way on updates).

## Keycloak setup

- **Realm as code.** `scripts/setup-keycloak.mjs` defines the realm, client, roles and mapper (`REALM_CONFIG`, `CLIENT_CONFIG`, `ROLES`, `ROLES_MAPPER` at the top) and applies them through the admin API, so changes are readable diffs and no secrets are committed. Edit, then run it with `--settings-only` (bootstrap does this on every update). A full run also regenerates `KEYCLOAK_CLIENT_SECRET` in `.env` and needs a backend restart. It keeps the app roles out of the realm's default roles (otherwise every new account would be approved), and lists enabled accounts whose email isn't verified.
- **Where it's reachable.** Browsers: `<PUBLIC_APP_URL>/sso/` through nginx, which strips the prefix (`KC_HOSTNAME` is the public `/sso` URL, so Keycloak's links include it). The backend: `http://keycloak:8080` on the Docker network (`KC_HOSTNAME_BACKCHANNEL_DYNAMIC`). The admin console: only `KEYCLOAK_ADMIN_URL` (default `http://localhost:8082`); nginx returns 404 for `/sso/admin/` and the `master` realm.
- **Approving by hand:** giving an account `app-user` in the admin console takes effect within 5 minutes. The first backend start against a realm grants `app-user` to every existing account once (`slicerhub.appUserGrantedAt` realm attribute); until that's confirmed the gate stays open.
- Production mode via `KEYCLOAK_START_COMMAND=start`. nginx rate-limits the registration and reset endpoints (they send email); login lockout is Keycloak's brute-force detection.
- Client `slicer-web-backend`: standard flow only (the password grant is off), PKCE `S256`, exact redirect and post-logout URIs, back-channel logout URL with session required.
- Realm: SSO idle 30 min / max 12 h, email verification, registration, SMTP from `SMTP_*` (Mailpit locally), events kept 30 days.
- Theme `keycloak/themes/slicerhub` (login pages and emails) extends `keycloak.v2` with CSS, one script and messages only, so Keycloak upgrades keep working. It follows the light/dark theme of the last account on the device. Colours mirror `dev/components/theme.js`: keep both in step and re-check contrast (WCAG 2.1 AA, checked with axe). With `start-dev` edits show on reload; production mode caches themes, so restart Keycloak. English only.
- Email: outside production with no `SMTP_*` set, Keycloak's emails go to the local Mailpit (http://localhost:8025) and never leave the machine. In production, configure SMTP or Keycloak can't send verify, reset or setup emails.

## Sessions

| Rule | Value |
|---|---|
| Idle | 30 min (`SESSION_IDLE_MINUTES`). Only real use counts: the page reports keys, pointer, wheel and touch (also inside same-origin viewer frames) to `POST /api/auth/activity` at most once a minute. Polling and heartbeats don't extend a session. Tabs share the session; an idle tab asks the server before ending anything. Full Slicer closes two minutes earlier, saving unsaved changes as a new file ([files-and-uploads.md](files-and-uploads.md)). |
| Absolute | 12 h from sign-in (`SESSION_MAX_HOURS`). A re-issued session (profile update) keeps the original sign-in time and retires the old token. |
| Enforced | On every request, by the server. The browser timer only warns. |

**A session that ends mid-work** (`dev/services/authFetch.js`, the TUS uploader): any 401 opens "Your session ended", which signs in again in a Keycloak popup and retries the request once; unsaved scenes stay in memory. Signing in as a different account reloads the page. When the app ends a session (sign-out, idle, 12 h, procedure mode over) it also ends the Keycloak sign-in, so refreshing a timed-out screen asks for the password.

**Procedure mode** keeps a theatre workstation signed in for a long case.

- Started from the user menu: a length (default 8 h) or "until I end it", an acknowledgment every time, and a fresh password at Keycloak (`prompt=login&max_age=0`; the ID token's `auth_time` and account are checked).
- While on: no idle timeout and no 12 h limit, until `procedure_until`. The account re-check and back-channel logout still apply. A banner shows the end time and "End procedure mode"; after 10 s (or 3 s after keyboard focus leaves it) it collapses to a small "Procedure mode on" tab at the top edge, which opens it again. With 10 min left the tab and banner turn gold and count down; with 5 min left, red.
- Ending it early returns to the normal rules, with the idle window starting then. The session token lives 12 h, or until the procedure end if later, so ending early doesn't cut the session short.
- When it runs out the workstation is signed out of the app and Keycloak, and the page shows "Procedure mode ended". The sign-out goes through Keycloak's page only when Keycloak won't ask "Do you want to log out?"; if the page was asleep or closed, the server's cleanup of expired sessions ends the Keycloak sign-in instead (every 5 minutes, and when a sign-in starts if it hasn't run in the last 15 seconds), so signing in there asks for the password. Start and end are audit events; the end says `ended_by_user` or `ran_out` (recorded however the session goes: a request, sign-out, or that cleanup).
- Settings: `PROCEDURE_MODE_ENABLED` (`true`), `PROCEDURE_MODE_DEFAULT_HOURS` (`8`), `PROCEDURE_MODE_MAX_HOURS` (`24`, clamped to the code cap).
- Known gap: Full Slicer seats have their own lease timers, so a long network outage can still stop a seat.

**Storage.** Sessions and the auth audit log are Payload collections only the backend can use (`app-sessions`, `auth-audit-events`); the audit log is readable in Payload admin and pruned after `AUTH_AUDIT_RETENTION_DAYS` (30). If Payload is unavailable, requests get a 503 ("Sign-in is temporarily unavailable"), and sign-out still clears the cookie. Until December 2026 these lived in a SQLite database, now removed (bootstrap deletes the old file).

## Case access

A user's role on a case is the highest of:

1. **Site admin** (`app-admin`): admin on every case.
2. **Owner** (`owner_id` is their Keycloak sub): admin.
3. **Keycloak group** `case:{caseId}:{admin|collaborator|read_only}`: the backend manages membership through the Keycloak admin API (`services/keycloakAdmin.js`).
4. **SlicerHub group** linked to the case (`case-group-access`): its members get that role while they're in the group (`services/caseGroupAccess.js`).

Org admins have only the roles their membership gives them. A former site admin's marker membership reads as read only.

| Role | Read | Upload | Invite | Edit / delete case |
|---|---|---|---|---|
| admin | ✓ | ✓ | ✓ (added at once) | ✓ |
| collaborator | ✓ | ✓ | ✓ (waits for a case admin to approve) | ✗ |
| read_only | ✓ | ✗ | ✗ | ✗ |

Checked on every case route (`utils/caseAccess.js`, `assertCaseAccess`) and on every Full Slicer heartbeat: someone removed from a case loses its files in their seat.

## Security and privacy

- Exposed to the internet: Keycloak's sign-in and registration pages, including password reset. Mitigated by the blocked admin console, brute-force detection, nginx rate limits, production mode, TLS at Cloudflare and keeping Keycloak patched.
- Procedure mode risk (accepted): anyone at the workstation acts as the user; mitigated by the fresh password, the acknowledgment, the banner, the cap, audit events and a site switch.
- Keycloak login events include IP address and client, kept 30 days for security investigations (state this in the privacy notice). The app stores no IP, user agent or login identity: sessions hold the user id, times, the Keycloak session id and the encrypted ID token, all deleted with the session.
- The theme cookie identifies no one. PHI handling is unchanged.

## Code map

| Where | What |
|---|---|
| `backend/src/auth/oidc.js` | Code flow, logout URL, back-channel token checks |
| `backend/src/auth/session.js`, `middleware/authMiddleware.js` | Issue and check the app session; session rules |
| `backend/src/auth/sessionStore.js` | Session rows in Payload |
| `backend/src/auth/procedureMode.js`, `accountRefresh.js`, `auditLog.js`, `tokenCrypto.js` | Procedure mode, Keycloak re-check, audit events, ID-token encryption |
| `backend/src/routes/auth.js` | `/api/auth/*` |
| `backend/src/utils/caseAccess.js`, `services/caseGroupAccess.js`, `services/keycloakAdmin.js` | Case roles |
| `dev/services/authFetch.js`, `keycloakPopup.js`, `sessionActivity.js` | 401 handling, popup sign-in, real-use tracking |
| `scripts/setup-keycloak.mjs`, `keycloak/themes/slicerhub/` | Realm as code, theme |
