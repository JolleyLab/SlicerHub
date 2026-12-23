# Hosting

**Status:** Docker Compose on one physical server today; cloud options evaluated (September 2026, updated December 2026).
**Audience:** technical and non-technical stakeholders.

## Today

The whole stack runs with Docker Compose on a physical machine, reached through a Cloudflare Tunnel ([DEPLOYMENT.md](../DEPLOYMENT.md)). Usage is research-scale, but we're planning for growth and for two deployment models:

- **Institutional:** a self-contained stack inside a hospital's or university's own cloud, with strict data residency.
- **Shared research:** one instance for collaboration across institutions.

| Component | What it does |
|---|---|
| nginx | Single entry point: the SPA, `/api/*`, Keycloak's pages at `/sso/`, SlicerWeb, and Full Slicer seats (WebSockets, TUS uploads without buffering) |
| Frontend | Lit web components, no server-side rendering |
| Backend | Node.js/Express BFF: the browser only talks to it. Sessions, case API, file serving, email, Full Slicer seat lifecycle |
| Payload CMS | Runs inside the backend (Local API) on Postgres: cases, attachments metadata, comments, groups, invites, preferences, sessions, audit log. A separate Payload admin UI for internal use |
| Keycloak | Accounts, sign-in, hospital SSO (SAML/OIDC); its own Postgres ([auth.md](./auth.md)) |
| Files | Anonymized imaging uploaded with TUS (resumable, for unreliable clinical connections); local disk today, object storage planned, with [cheaper tiers for archived cases](#file-storage-and-tiers) |
| Email | nodemailer over SMTP (Resend in production) |
| SlicerWeb | In-browser viewer, a static site served by nginx |
| Full Slicer | Per-user 3D Slicer desktop on an NVIDIA GPU, in the browser via noVNC ([slicer-gui-gpu/README.md](../slicer-gui-gpu/README.md)) |

**What hosting must handle:** GPU sessions are on demand and concentrated in working hours, so pay-per-use and scaling with demand matter more than 24/7 capacity. Also: long-term file retention with tiers, audit logging and monitoring (minimal today), and costs that stay predictable as usage grows.

## Cloud options: Azure or AWS

Both can host the application unchanged (the same containers and Postgres). Both offer US data residency and a HIPAA BAA, and either way client SSO is Keycloak configuration, not code.

```
Browser → HTTPS → entry point
    ├── /       → frontend
    ├── /sso/   → Keycloak (sign-in pages; admin console not public)
    └── /api/*  → backend ── Payload → PostgreSQL
                          ├─ files → Blob / S3 (signed URLs)
                          └─ Full Slicer seats → GPU host (stream goes straight to the browser)
```

The backend reaches Keycloak internally (`KEYCLOAK_URL`, e.g. `http://keycloak:8080` or a private hostname); only `/sso/` is public, with `KC_HOSTNAME` set to that URL and `KEYCLOAK_START_COMMAND=start`. In the cloud, run `setup-keycloak.mjs` once against a temporarily reachable admin URL (`KEYCLOAK_ADMIN_URL`), then close it again.

### Azure

| Service | Role | Est. monthly cost |
|---|---|---|
| Container Apps | Backend (with Payload), frontend, Keycloak | ~$0–50 (scales to zero) |
| Container Registry | Images | ~$5 |
| PostgreSQL Flexible Server | Databases | ~$15–50 |
| Blob Storage | Files | ~$2–10 |
| Key Vault | Secrets (Managed Identity, no credentials to configure) | ~$5 |
| Ingress | HTTPS routing, built in | Included |
| **Total, light use** | | **~$50–80** |

Stages: **1** launch (pilots, non-clinical data); **2** private networking (Private Endpoints) and Azure Monitor, required before real patient data (+~$30–50); **3** Front Door (CDN, WAF, DDoS) and Static Web Apps for the frontend (+~$35–50).
Savings: Blob SAS URLs instead of a shared file system (saves ~$100/month of Azure Files Premium); [storage tiers](#file-storage-and-tiers) for archived cases; free storage service endpoints; a Log Analytics retention policy from day one ($2.30/GB ingested).

### AWS

| Service | Role | Est. monthly cost |
|---|---|---|
| ECS on Fargate | Backend (with Payload), frontend, Keycloak | ~$0–60 (scales to zero) |
| ECR | Images | ~$5 |
| Application Load Balancer | HTTPS routing (separate) | ~$16–20 |
| RDS for PostgreSQL | Databases | ~$15–50 |
| S3 | Files | ~$2–10 |
| Secrets Manager | Secrets (IAM task role) | ~$5–8 |
| **Total, light use** | | **~$65–100** |

Stages: **1** launch (AWS Copilot automates most setup); **2** VPC with private subnets, NAT Gateway, VPC endpoints, CloudWatch and X-Ray (+~$20–40); **3** CloudFront, WAF and Amplify for the frontend (+~$20–40).
Savings: presigned S3 URLs instead of EFS; [storage tiers](#file-storage-and-tiers) for archived cases; a free S3 gateway endpoint; Fargate Spot for the frontend only; CloudWatch retention ($0.50/GB ingested).

### Comparison

| | Azure | AWS |
|---|---|---|
| Light use (Stage 1) | ~$50–80/mo | ~$65–100/mo |
| Heavy use (50+ clinicians, 1–5 TB, Stage 3) | ~$400–780/mo | ~$420–800/mo |
| HTTPS routing | Built in | Separate load balancer |
| Secrets from containers | Managed Identity | IAM role + policy |
| Private networking | Private Endpoints | VPC, subnets, NAT, route tables, security groups |
| Scale to zero | Default | Needs an auto-scaling policy |
| Setup, first time (Stage 1) | 1–3 days | 3–7 days (less with AWS experience or Copilot) |
| Ongoing configuration | Fewer moving parts | IAM policies and security groups drift over time |
| Logging cost | ~4× more per GB | Cheaper, simpler to start |
| People and tooling | Good | Larger talent pool and ecosystem |

At heavy use, database and compute size dominate and the two converge. Stage 2 networking is 1–3 days on either. Moving between clouds later is configuration work (roughly 20–40 hours at Stage 1), growing as more is built on one. An existing cloud footprint at the organisation or its clients is a real advantage for that cloud.

**Grants:** AWS has NIH STRIDES (for NIH-funded research), research credits and AWS Activate; Microsoft has Azure for Research, AI for Health and nonprofit pricing. Eligibility needs a conversation with each provider's healthcare team.

**Cold starts:** scaled to zero, the first visit after a quiet period waits for services to start (frontend ~3–5 s, backend ~4–8 s, Payload ~10–20 s, Keycloak ~15–25 s). The page can wake the backend in the background while the person signs in; one minimum replica each for the backend and Keycloak (~$50/month) removes the wait.

## File storage and tiers

**Status:** planned, not built. Files are on local disk today, and archiving a case only changes its status.

Case files go to object storage (Blob or S3) from the start of a cloud deployment, so that files can move to cheaper storage once a case is no longer active. A shared file system such as Azure Files can't set a tier for each file, so starting there would mean migrating twice.

| Tier | Azure | AWS | Used for | Opening a file | Minimum charge |
|---|---|---|---|---|---|
| Active | Hot | S3 Standard | Active cases | Immediate | None |
| Archived | Cool | Standard-IA | Archived cases | Immediate | 30 days |
| Long archived | Cold | Glacier Instant Retrieval | Cases archived a long time | Immediate | 90 days |
| Deep archive | Archive | Glacier Deep Archive | Long-term retention only | Restore first: up to 15 hours (Azure), typically within 12 (AWS) | 180 days |

Cheaper tiers cost less to store but more to read. A file deleted or moved before its minimum period is still charged for the rest of it.

**How it will work:**

- **The case decides the tier, not a file's age.** Archiving a case moves its files to the archived tier; reopening it moves them back. A cloud rule based on age alone could move files in a case someone is still using.
- **The first three tiers look the same to users.** Files open normally from all of them.
- **Deep archive comes later, if at all.** It needs a way to request a restore, wait for it and be told it's ready. Add it only when storage volume or a retention rule justifies it.
- **Uploads are staged first.** They land on a small disk that survives restarts (on Azure, a small Azure Files share), and move to object storage once they have finished and passed any checks, such as de-identification. Unchecked files never reach long-term storage.

**What needs building:**

1. The object storage adapter, the move from staging, and fetching a file from object storage when it's opened in Full Slicer.
2. Each file's tier and when it was last opened, recorded from the first day: past use can't be recovered later.
3. Changing the tier when a case is archived or reopened. Cases also need a way to be reopened in the app, which they don't have today.
4. Moving long-archived cases to the third tier.

## Full Slicer on a GPU host

The figures above cover the application. Full Slicer seats need an NVIDIA GPU host that runs Docker next to the backend, operated by the organisation or the client (e.g. an Azure NC/NV-series VM). Add-ons are updated by a daily sync on that host, not by publishing images. Setup: [slicer-gui-gpu/README.md](../slicer-gui-gpu/README.md#gpu-hosts-azure-and-similar).

### Planned: app in the cloud, GPUs on site

**Status:** planned, not built. Today the backend and the seats must be on the same machine.

The web app runs in the cloud, and Full Slicer seats run on GPU hosts the institution already owns. Cloud GPUs can be hard to get, so this allows a move to the cloud without waiting for them. If a host can be anywhere, cloud GPU hosts can be added later without a redesign.

```
Browser → cloud entry point → backend ── private link ──► GPU service (one per on-site host)
                                 │                             └─ Full Slicer seats
                                 └─ Blob / S3 ── case files ──► copied to the seat's host
```

**Why it doesn't work yet:**

| Today | Needed |
|---|---|
| The backend starts seats through the Docker socket on its own machine | A small GPU service on each host that starts, checks, renews and stops seats. Docker itself is never exposed to the network. |
| One host, and every seat is given all its GPUs | Placement: choose a host and GPU with room, and say so when they're all full |
| Case files, open requests and seat status pass through shared local folders | The GPU service fetches files through short-lived links and reports status. Files are still removed when the seat stops or its user loses access to the case. |
| nginx reaches a seat by its container name | Routing to the right host, with the same sign-in and seat-owner checks |
| A scene saved from Full Slicer is read from the seat's local folder and streamed into storage | The GPU service streams it back instead; the save route stays the same, and the scene gets the same checks as uploads |

Each host also needs its own identity to prove itself to the app (Azure Arc or a certificate, for example), [seat isolation](../slicer-gui-gpu/README.md#seats) and the daily add-ons sync.

**Where viewer traffic goes** is the main design choice:

- **Through the cloud:** one entry point and one place for access checks. For someone on site, the stream travels to the cloud and back, which may add delay and data-transfer cost. Seat connections stay open for hours, so every proxy on the way must allow that; Azure Container Apps has a 240-second request limit, and its effect on WebSockets needs testing.
- **Through a viewer gateway on site:** a shorter path for people on site, with the cloud app still deciding who may connect. It's one more service to run, and people elsewhere need a way to reach it.

**Order of work:**

1. **Connection test:** from the cloud, start one seat on an on-site GPU, open a de-identified file, view it in a browser and shut it down. This tries the riskiest part first.
2. The GPU service and file transfer, on one host.
3. Viewer routing, once the choice above is made.
4. Placement across several GPUs and hosts.
5. Save-back.

**To find out from the institution:** which GPUs, and in how many machines; whether they're shared or behind a scheduler such as Slurm or Kubernetes; whether Docker and a long-running service are allowed, and who administers the hosts; the private link's bandwidth and latency; whether people outside the institution may use the GPUs; and whether the hosts can reach the internet.

**To measure first:** peak simultaneous seats, GPU memory per seat and typical session length. These decide how many seats each GPU can hold.

## Secrets

The app reads secrets from environment variables only: `.env` on the server today (generated by bootstrap), Key Vault or Secrets Manager in the cloud. Rules and rotation: [secrets-management.md](./secrets-management.md).

## Development and releases

**Status:** the direction to take. The app runs fully in Docker Compose today; the rest is planned.

One codebase, with Compose as the default and each cloud as an optional way to deploy it. Nobody should need a cloud account to develop, test or self-host.

| Part | Local and self-hosted | Azure (AWS equivalents above) |
|---|---|---|
| Files | Local disk | Blob |
| Full Slicer seats | GPU service on the same machine | GPU service on remote hosts |
| Databases | Postgres containers | Managed PostgreSQL |
| Secrets | `.env` ([other options](./secrets-management.md#why-not-a-secrets-manager-yet)) | Key Vault |
| Email | Mailpit, or the site's SMTP | The site's SMTP |
| Sign-in | Keycloak | Keycloak, plus hospital SSO |

**Rules:**

- Cloud-specific code lives only in adapters and deployment files, never in routes or pages.
- Every feature works with the local column. One that needs a cloud service needs a local equivalent too.
- The GPU service is the same one locally and remotely. If local development kept using Docker directly, the remote path could break unnoticed.
- No branch or fork per institution. Differences are settings; otherwise every fix is repeated for each site.
- Development uses synthetic or public de-identified data, never an institution's files.

**How a change reaches an institution:**

1. Develop in Compose.
2. Automated tests run on each change. The same storage tests run against local disk, Azurite (Microsoft's local Blob emulator) and, if an S3 adapter is built, MinIO.
3. A numbered version is released as built images. Every site runs the same images with its own settings.
4. The version is tried on a staging copy before production. For cloud sites, this is the only step that needs a cloud account: it covers identity, networking and platform limits.

**What's missing, in order:**

1. **Separate development and production setups.** `docker-compose.yml` mounts the source code into the containers, which belongs in a development-only file. (The frontend image already works without the mount.)
2. **Automated tests on each change.** The repo has no CI workflows.
3. **Versioned releases,** with upgrade notes and a tested way back, especially for database changes. Sites update from source today.
4. **The Full Slicer image.** It isn't published until the NVIDIA terms are reviewed ([licenses/README.md](../licenses/README.md)), so each site builds its own for now.

The first two come before the cloud work: they're useful wherever the app is hosted, and they protect local development while the storage adapter and GPU service are added.

## Decisions still to make

| Decision | Options |
|---|---|
| Cloud provider | Azure / AWS (or stay on the physical server) |
| Launch stage | Stage 1 in both cases; Stage 2 before real patient data |
| Cold starts | Background wake-up (free) / minimum replicas (~$50/month) |
| Hospital SSO | When the first client needs it (Keycloak configuration) |
| GPU host | Client- or org-provided NVIDIA host |
| Viewer traffic, with GPUs on site | Through the cloud / through a viewer gateway on site |
| File retention | How long files are kept, whether they can be deleted, and how quickly an archived case must open (decides whether deep archive is an option) |
| When to move to the third tier | How long after archiving; depends on file sizes and how often archived cases are opened |

*Costs are estimates for light use at current public pricing.*
