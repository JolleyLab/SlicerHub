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
| Files | Anonymized imaging uploaded with TUS (resumable, for unreliable clinical connections); local disk today, object storage planned, with hot/cold tiers for old cases |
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
Savings: Blob SAS URLs instead of a shared file system (saves ~$100/month of Azure Files Premium); lifecycle tiers Hot → Cool → Cold → Archive; free storage service endpoints; a Log Analytics retention policy from day one ($2.30/GB ingested).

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
Savings: presigned S3 URLs instead of EFS; lifecycle tiers Standard → IA → Glacier Instant → Deep Archive; a free S3 gateway endpoint; Fargate Spot for the frontend only; CloudWatch retention ($0.50/GB ingested).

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

## Full Slicer on a GPU host

The figures above cover the application. Full Slicer seats need an NVIDIA GPU host that runs Docker next to the backend, operated by the organisation or the client (e.g. an Azure NC/NV-series VM). Add-ons are updated by a daily sync on that host, not by publishing images. Setup: [slicer-gui-gpu/README.md](../slicer-gui-gpu/README.md#gpu-hosts-azure-and-similar).

## Secrets

The app reads secrets from environment variables only: `.env` on the server today (generated by bootstrap), Key Vault or Secrets Manager in the cloud. Rules and rotation: [secrets-management.md](./secrets-management.md).

## Decisions still to make

| Decision | Options |
|---|---|
| Cloud provider | Azure / AWS (or stay on the physical server) |
| Launch stage | Stage 1 in both cases; Stage 2 before real patient data |
| Cold starts | Background wake-up (free) / minimum replicas (~$50/month) |
| Hospital SSO | When the first client needs it (Keycloak configuration) |
| GPU host | Client- or org-provided NVIDIA host |

*Costs are estimates for light use at current public pricing.*
