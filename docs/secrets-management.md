# Secrets Management

**Status:** Active
**Last updated:** December 2026

## Where secrets live

All secrets live in the repo's `.env` file, next to the other settings. Git ignores it. Docker Compose reads it, and the app reads secrets only from environment variables, so the place they're stored can change later without code changes.

`node scripts/bootstrap.mjs` creates `.env` if needed and generates every secret a setup needs, so no install runs on a known default:

| Secret | Set by | Used by |
|---|---|---|
| `KEYCLOAK_DB_PASSWORD`, `PAYLOAD_DB_PASSWORD` | bootstrap | the two Postgres databases |
| `KEYCLOAK_ADMIN_PASSWORD` | bootstrap | Keycloak's master admin; the backend and setup scripts use it for the admin API |
| `PAYLOAD_SECRET` | bootstrap | Payload (backend and admin UI) |
| `AUTH_TOKEN_KEY` | bootstrap | encrypts the ID token stored with each session |
| `KEYCLOAK_CLIENT_SECRET` | `setup-keycloak.mjs` | the backend's sign-in client |
| `JWT_SECRET` | you, in production | outside production, if unset, the backend generates one and keeps it in its data volume |
| SMTP / Resend keys, `CLOUDFLARED_TUNNEL_TOKEN`, `VNC_PASSWORD` | you, when you turn on that feature | see `.env.example` |

The list bootstrap generates is in `scripts/lib/secrets.mjs`. To add a secret, add it to `.env.example`. If every install needs it, also add it to that list.

Database passwords only take effect when a database volume is first created. If bootstrap finds an existing database volume with no password in `.env`, it writes the old built-in default the database was created with, and warns that it's a public default.

## Rules

- Never commit `.env`, paste it into chat or tickets, or share it on screen.
- On a server, only its owner should be able to read it: `chmod 600 .env` (bootstrap does this on Linux and macOS).
- Each server has its own `.env` with its own values. Don't copy a laptop's `.env` to a server.
- On a server others can reach, nothing should be on a public default. Bootstrap warns if a database or Keycloak admin password is. With `NODE_ENV=production`, the backend refuses to start without a strong `JWT_SECRET` and an `AUTH_TOKEN_KEY`.
- Back up a server's `.env` the same way as its database backups, and keep it as protected as they are. Without it, the databases can't be opened and existing sessions can't be decrypted.

## Changing a secret

After any change, run `docker compose up -d` so the affected services are recreated with the new value.

- **`AUTH_TOKEN_KEY`:** move the old value to `AUTH_TOKEN_KEY_PREVIOUS` and set a new one. Existing sessions keep working. Remove the previous key after the session lifetime has passed.
- **Database passwords:** change the password in Postgres first, then in `.env`. For Payload, also update the password inside `PAYLOAD_DATABASE_URI`:
  ```bash
  docker exec -it payload-db psql -U payload -d payload -c "ALTER USER payload WITH PASSWORD 'new-value';"
  docker exec -it keycloak-db psql -U keycloak -d keycloak -c "ALTER USER keycloak WITH PASSWORD 'new-value';"
  ```
- **`KEYCLOAK_ADMIN_PASSWORD`:** Keycloak only reads it when creating the master admin. Change the password in the Keycloak admin console (master realm → Users → admin), then put the same value in `.env`.
- **`KEYCLOAK_CLIENT_SECRET`:** regenerate it in the Keycloak admin console (slicer-web realm → Clients → slicer-web → Credentials) and paste it into `.env`. Users stay signed in.
- **`PAYLOAD_SECRET`:** set a new value. Payload admin users have to sign in again.

## Why not a secrets manager (yet)

Until November 2026 the stack ran Infisical, a self-hosted secrets manager, and `scripts/start.mjs` loaded secrets from it. It was removed because, on a single machine, it added three containers, a manual setup step, and license questions (its image includes enterprise-licensed code; its Redis is no longer open source since 7.4). It gave little protection in return: its own login sat in the same `.env` on the same machine, so anyone who could read `.env` could read every secret either way.

Revisit when any of these become true:
- several people manage a deployment's secrets;
- several servers need the same secrets;
- an audit trail of who read or changed a secret is required.

At that point, choose a store that fits the deployment:

| Deployment | Store |
|---|---|
| One server | `.env`, on an encrypted disk |
| Hospital or university with its own secrets manager | Theirs: their security team already approves and runs it |
| Azure or AWS | The platform's own store ([below](#moving-to-azure-or-aws)) |
| Several self-hosted servers, no existing manager | [OpenBao](#self-hosting-openbao) |

## Self-hosting: OpenBao

**Status:** an option, not built or tested with SlicerHub.

[OpenBao](https://openbao.org/) is an open-source fork of HashiCorp Vault. It's the preferred choice if a deployment has to run its own secrets manager:

- **Licence:** MPL-2.0. Vault itself has been under the Business Source License, which isn't open source, since 2023.
- **Less to run than Infisical:** one service with built-in (Raft) storage, so no separate database or Redis.
- **Portable:** runs on a hospital's own servers or in any cloud.
- **Covers the gaps in `.env`:** access rules per service, and an audit log once an audit device is turned on.

It also has costs:

- **Unsealing:** it starts locked after every restart. Someone enters the unseal keys, or it's set up to [unseal automatically](https://openbao.org/docs/concepts/seal/), which needs a key kept somewhere else, ideally off that server.
- **Upkeep:** it needs its own backups, upgrades and TLS certificates. If it's down, services may not be able to start.
- **Little gain on one server:** the credential that opens it sits on the same machine as the app, as it did with Infisical.

**How it would connect:** the app keeps reading environment variables. [OpenBao Agent](https://openbao.org/docs/agent-and-proxy/agent/) runs on each server, signs in to OpenBao and [writes the secrets to a file](https://openbao.org/docs/agent-and-proxy/agent/template/) that Compose reads in place of `.env`. The app's code doesn't change, but the setup does: `bootstrap.mjs` and `setup-keycloak.mjs` write secrets to `.env` today, and would need to write them to OpenBao. Services still have to be recreated to pick up a changed secret.

Before adopting it, check that the site's security team accepts it, including whether they need a vendor support contract.

## Moving to Azure or AWS

The app only reads environment variables, so the platform injects them instead of `.env`:

- **Azure:** put each secret in Azure Key Vault and give each Container App a managed identity. Reference the secrets in the app definition (`secretRef` → `keyVaultUrl`).
- **AWS:** put each secret in Secrets Manager and reference it in the ECS task definition (`valueFrom` with the secret's ARN). The task's IAM role grants read access.

No application code changes. The setup scripts do need one: they write generated secrets to `.env`, not to the platform's store.
