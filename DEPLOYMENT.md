# Installing SlicerHub

This guide covers:

- [What you need](#what-you-need)
- [Fresh install: local development](#fresh-install-local-development)
- [Fresh install: server](#fresh-install-server)
- [Setting up email](#setting-up-email)
- [Updating an existing install](#updating-an-existing-install) (and [rolling back](#rolling-back-an-update))
- [Troubleshooting](#troubleshooting)

The whole stack runs with Docker Compose:

- **nginx** serves the app on port 8000.
- **Keycloak** handles sign-in, sign-up and password reset. Its pages are served at `/sso/`.
- **Payload CMS on Postgres** stores cases, files, groups and invites.
- **backend** is the Node API.
- **Full Slicer** containers (one per user seat) and the in-browser SlicerWeb are the viewers.

One script, `scripts/bootstrap.mjs`, sets all of this up and is safe to run again.

## What you need

- **Docker** with Compose v2 (`docker compose version`).
- **Node.js 20 or later** on the host (`node -v`). It runs only the setup scripts; the app itself runs in containers.
- **Git.**
- **For the viewers, an NVIDIA GPU** with drivers and the [NVIDIA Container Toolkit](https://docs.nvidia.com/datacenter/cloud-native/container-toolkit/). See [licenses/README.md](licenses/README.md) for the runtime license terms.
- **Disk space:** about 30 GB for images, plus room for uploaded case files.
- **Optional: your network's CA certificates.** Most installs don't need this. If your network intercepts HTTPS (for example with Netskope or Zscaler), put its CA certificates in `certs/` before the first build. See [certs/README.md](certs/README.md).

## Fresh install: local development

```bash
git clone https://github.com/JolleyLab/SlicerHub.git slicer-web
cd slicer-web
docker compose --profile slicer-gui build slicer-gui-base slicer-gui   # Full Slicer images (slow, once)
node scripts/bootstrap.mjs
```

Bootstrap does the following:

- creates `.env` with the local defaults;
- generates every secret;
- starts the stack and sets up Keycloak and Payload;
- asks for an **admin email and password**. These become the first SlicerHub site admin, which signs in to the app, and the login for the Payload admin dashboard. The Keycloak admin console has its own login (below).

When it finishes:

| What | Where |
|---|---|
| App | http://localhost:8000 |
| Keycloak admin console | http://localhost:8082/admin (user `admin`, password `KEYCLOAK_ADMIN_PASSWORD` in `.env`) |
| Payload admin | http://localhost:3001/admin |
| Email sent by the app and Keycloak | http://localhost:8025 (Mailpit; nothing leaves your machine) |

After that, `docker compose up -d` and `docker compose down` are all you need.

## Fresh install: server

These steps assume a Linux server, with TLS ending at a proxy in front of it, such as a Cloudflare tunnel.

**1. Get the code and create `.env`:**

```bash
git clone https://github.com/JolleyLab/SlicerHub.git slicer-web
cd slicer-web
cp .env.example .env
chmod 600 .env
```

**2. Edit `.env`.** At minimum, set these:

```bash
COMPOSE_PROFILES=keycloak,payload,cloudflare   # drop cloudflare if you don't use a tunnel
AUTH_PROVIDER=keycloak
NODE_ENV=production
PUBLIC_APP_URL=https://your-site.example        # the address people type; sign-in and email links use it
CORS_ORIGINS=https://your-site.example
KEYCLOAK_START_COMMAND=start                    # Keycloak in production mode
COOKIE_SECURE=true                              # TLS ends at the proxy
CLOUDFLARED_TUNNEL_TOKEN=...                    # if using the tunnel; point it at http://nginx:80

# Email: see "Setting up email" below
SMTP_HOST=...
SMTP_PORT=587
SMTP_USER=...
SMTP_PASS=...
SMTP_FROM=SlicerHub <noreply@your-site.example>
SMTP_ENABLED=true
```

Also fill in the other values in the "Required for production" block of `.env.example`.

Leave the database passwords, `KEYCLOAK_ADMIN_PASSWORD`, `PAYLOAD_SECRET` and `AUTH_TOKEN_KEY` empty: bootstrap generates them. See [docs/secrets-management.md](docs/secrets-management.md) for how to change or rotate them later.

**3. Build and set up:**

```bash
docker compose build
docker compose --profile slicer-gui build slicer-gui-base slicer-gui
node scripts/bootstrap.mjs
```

Keycloak's first start in production mode takes a minute or two.

**4. Check:**

- `https://your-site.example` shows the SlicerHub sign-in page, and you can sign in as the admin.
- Emails from Keycloak (for example the one that verifies a new account) link to your site, not to `localhost`.
- You can create a case, upload a file, and open it in Slicer Web and in Full Slicer.

The Keycloak admin console isn't reachable through the public site. To use it, open an SSH tunnel to the server:

```bash
ssh -L 8082:localhost:8082 <server>
```

Then browse to http://localhost:8082/admin.

## Setting up email

A server needs a working email (SMTP) service. Without one, real emails are not sent. Nobody can verify their email or finish an invite. For testing locally, nothing is needed: email goes to Mailpit at http://localhost:8025. 

Email is sent by:

- **Keycloak:** email verification, account setup links for invited people, and the migration's `--send-setup-emails`.
- **The backend:** emails to admins and reviewers, for example when someone requests access.

Both use the same `SMTP_*` settings in `.env`. Locally, nothing is needed: email goes to Mailpit at http://localhost:8025.

**1. Choose a provider.** Any service that offers SMTP works, for example:

- your institution's mail relay;
- a transactional email service such as Resend, Amazon SES, Mailgun or SendGrid.

The provider sees the address and content of every email sent, so pick one your institution is happy with.

**2. Verify your sending domain** with the provider. This usually means adding the SPF and DKIM DNS records it gives you, for example in Cloudflare DNS. Without them, most email ends up in spam or is rejected. `SMTP_FROM` must use an address on that domain.

**3. Create an SMTP login** (username and password, or an API key used as the password).

**4. Fill in `.env`:**

```bash
SMTP_HOST=smtp.your-provider.example
SMTP_PORT=587
SMTP_SECURE=false        # false for port 587 (STARTTLS); true for port 465 (TLS from the start)
SMTP_USER=...
SMTP_PASS=...
SMTP_FROM=SlicerHub <noreply@your-site.example>
SMTP_ENABLED=true
```

The backend checks the mail server's certificate, and won't log in without encryption. A mail relay with a certificate from your institution's own CA needs that CA added first ([certs/README.md](certs/README.md)).

For example, Resend uses `SMTP_HOST=smtp.resend.com`, `SMTP_USER=resend`, and an API key as `SMTP_PASS`.

**5. Apply it.** Bootstrap does this for you on a fresh install. If you set up or change email later, copy the settings into Keycloak and restart the backend:

```bash
node scripts/setup-keycloak.mjs --settings-only
docker compose up -d --force-recreate backend
```

**6. Test it:**

- in the Keycloak admin console, go to **Realm settings → Email** for the `slicer-web` realm and select **Test connection**.

If nothing arrives, check `docker compose logs keycloak` and `docker compose logs backend` for SMTP errors, and check your spam folder.

## Updating an existing install

```bash
git pull
node scripts/bootstrap.mjs
```

On an install that is already set up (`KEYCLOAK_CLIENT_SECRET` is in `.env`), bootstrap updates it without asking anything:

- generates any secret a newer version needs (for example `AUTH_TOKEN_KEY`; the backend won't start in production without it);
- removes containers and data of features that were taken out (see below), then rebuilds changed images and starts the stack (`docker compose up -d --build --remove-orphans`). When a Dockerfile or `package-lock.json` changed, the rebuild can take several minutes;
- reloads nginx;
- applies Keycloak realm changes (settings only: the client secret and admin account are kept);
- runs `setup-payload.mjs`, which creates or updates the Payload tables and seeds built-in data. The backend runs with `NODE_ENV=production`, and in that mode Payload never changes its own tables, so this step is what applies schema changes;
- restarts the backend.

**Data that bootstrap deletes.** Removed features' data is deleted for good on the first update that removes them. Back it up first if you need it. Since December 2026 that is the old SQLite database (`users.db`, in the backend's data volume and `backend/data/`), My Files / My Projects uploads (`backend/userFiles/`) and early prototype uploads (`backend/data/users/`). The lists are `RETIRED_CONTAINERS` and `RETIRED_DATA` in `scripts/bootstrap.mjs`.

If the Full Slicer image changed (`slicer-gui-gpu/`), also rebuild it:

```bash
docker compose --profile slicer-gui build slicer-gui
```

Running sessions keep the old image until they're stopped.

### Rolling back an update

Before updating, note the version you're on (`git rev-parse HEAD`) and back up the Payload and Keycloak databases:

```bash
docker compose exec -T payload-db sh -c 'pg_dump -U "$POSTGRES_USER" "$POSTGRES_DB"' > payload-backup.sql
docker compose exec -T keycloak-db sh -c 'pg_dump -U "$POSTGRES_USER" "$POSTGRES_DB"' > keycloak-backup.sql
```

Both files hold personal data: keep them private, and delete them once the update has proved good. A newer Keycloak upgrades its database the first time it starts, and an older one can't use it afterwards, so going back to an older Keycloak means restoring `keycloak-backup.sql` into an empty database.

To go back, check out the old version and follow its own update steps. A version can only be undone cleanly if nothing it added to the database is left for the older one to trip over: Payload's schema sync stops (and the backend exits) when it finds tables it doesn't know. So remove what the newer version added first.

**Rolling back past the SQLite removal (December 2026).** Drop the two tables it added, then run the older version's setup:

```bash
docker compose exec -T payload-db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "
  ALTER TABLE IF EXISTS payload_locked_documents_rels
    DROP COLUMN IF EXISTS app_sessions_id, DROP COLUMN IF EXISTS auth_audit_events_id;
  DROP TABLE IF EXISTS app_sessions, auth_audit_events CASCADE;"'
```

The older version starts with an empty SQLite database, so everyone signs in again. The data bootstrap deleted (see above) is gone unless you backed it up.

## Troubleshooting

- **The backend exits at startup and says Payload wants to drop a table or column.** A feature was removed and its schema is still in the database. Add the drop to `RETIRED_SCHEMA` in `scripts/setup-payload.mjs`, then run that script again.
- **"Relation … does not exist", or a failed query on a Payload table.** The tables are behind the code. Run `node scripts/setup-payload.mjs`, then `docker compose up -d --force-recreate backend`.
- **Sign-in or email links point to `localhost`.** `PUBLIC_APP_URL` is wrong. Fix it, then run `node scripts/setup-keycloak.mjs --settings-only` and restart the backend.
- **No emails arrive.** Check that `SMTP_*` and `SMTP_ENABLED=true` are set, then run `node scripts/setup-keycloak.mjs --settings-only`, which copies SMTP into Keycloak. Locally, look in Mailpit at http://localhost:8025.
- **A viewer won't start.** Run `docker compose logs backend`, and check that `nvidia-smi` works inside Docker (`docker run --rm --gpus all nvidia/cuda:12.4.1-base-ubuntu22.04 nvidia-smi`).
- **Builds or downloads fail with certificate errors.** Typical messages are `CERTIFICATE_VERIFY_FAILED` (pip), `SELF_SIGNED_CERT_IN_CHAIN` or `unable to get local issuer certificate` (npm/Node), or wget exiting with code 5. Your network probably intercepts HTTPS with its own CA (for example Netskope or Zscaler), which the containers don't trust. Add that CA as described in [certs/README.md](certs/README.md), then rebuild. Running Full Slicer sessions keep the old image until their containers are removed. Removing them (`docker rm -f <name>`; list them with `docker ps --filter name=slicer-gui-`) **closes the session and loses unsaved work**.
- **Image pulls fail with `x509: certificate signed by unknown authority`.** Same cause, but the fix is on the host: Docker itself must trust the CA. With Docker Desktop on Windows, make sure the CA is in the Windows certificate store, then restart Docker Desktop.
- **Compose builds fail with `failed to get build context certs`.** The `certs/` folder is missing. Restore it with `git checkout -- certs/README.md`; it doesn't need to contain any certificates.
- **Logs:** `docker compose logs -f backend` and `docker compose logs -f keycloak`.

## More detail

- Secrets: [docs/secrets-management.md](docs/secrets-management.md)
- Sign-in and sessions: [docs/auth.md](docs/auth.md)
- Full Slicer images, seats and add-ons: [slicer-gui-gpu/README.md](slicer-gui-gpu/README.md)
- Every setting: [.env.example](.env.example)
