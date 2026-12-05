# XreyStudioServer (XSS)

Self-hosted control panel for **Xray-core**: nodes, users, subscriptions, routing chains, balancers, monitoring, backups and Telegram notifications.

> **XSS** · `XreyStudioServer` · v2.62.13 · AGPL-3.0-or-later

[Русская версия](README.ru.md) · [Docs](docs/) · [Install](docs/install.md) · [API](docs/api.md) · [Architecture](docs/architecture.md)

![Dashboard](docs/screenshots/dashboard.png)

## Screenshots

| Dashboard | Nodes | Users |
|---|---|---|
| ![Dashboard](docs/screenshots/dashboard.png) | ![Nodes](docs/screenshots/nodes.png) | ![Users](docs/screenshots/users.png) |

| Inbounds | Chains | Subscription |
|---|---|---|
| ![Inbounds](docs/screenshots/inbounds.png) | ![Chains](docs/screenshots/chains.png) | ![Subscription](docs/screenshots/subscription.png) |

<details>
<summary>More screenshots</summary>

| Login | Public docs | Decoy mode |
|---|---|---|
| ![Login](docs/screenshots/login.png) | ![Public docs](docs/screenshots/public-docs.png) | ![Decoy mode](docs/screenshots/decoy.png) |

</details>

## Contents

- [Features](#features)
- [Architecture](#architecture)
- [Quick start](#quick-start)
- [Documentation](#documentation)
- [Testing and CI](#testing-and-ci)
- [Roadmap](#roadmap)
- [License](#license)

---

## Features

- **Users & access**: users, statuses, expiry/traffic limits, speed limits, HWID device limits, RBAC (`ADMIN`/`OPERATOR`/`USER`), organizations/squads.
- **Nodes & agents**: multi-node management, health checks, metrics, logs, Xray restart/update, jump-node support, extra IPv4 addresses, encrypted agent secrets.
- **Inbounds & protocols**: VLESS Reality, VMess WS, Trojan, Shadowsocks, Hysteria2/TUIC/WireGuard (sing-box adapter), AmneziaWG, recipes and full inbound CRUD.
- **Subscriptions**: public `/sub/<token>` page with QR, copy/import links, app instructions, formats `raw/base64/clash/singbox/json`, User-Agent format detection.
- **Chains & balancers**: RU→EU routing chains (bridge/relay hops), chain status/observability, balancers for multi-node distribution.
- **Routing & config**: hosts/rules, DNS profiles, config profiles/geodata, config generation/validation/apply/rollback, revisions.
- **Monitoring & reports**: Prometheus/Grafana, traffic reports/charts/CSV, audit log, alert history, Cheburcheck block checks with Telegram digest.
- **Notifications**: Telegram, webhook, SMTP, Signal.
- **Operations**: backups/restore, snapshots, updates, doctor diagnostics, `xss` CLI menu, API tokens/MCP.
- **Security**: HTTPS via Caddy, JWT auth, Argon2id passwords, Redis-backed rate limiting, CSRF/XSS/SQLi/IDOR protections, mTLS/signed agent channel, decoy entry mode.

## Architecture

```text
                    ┌─────────────────────────────┐
                    │        Caddy (TLS)          │
                    └──────────────┬──────────────┘
                                   │
              ┌────────────────────┴────────────────────┐
              │                                         │
     ┌────────▼────────┐                       ┌────────▼────────┐
     │  Next.js Panel  │                       │  Public /sub    │
     │  + Admin UI     │                       │  Subscription   │
     └────────┬────────┘                       └────────┬────────┘
              │                                         │
              └────────────────────┬────────────────────┘
                                   │ REST / JWT
                          ┌────────▼────────┐
                          │  NestJS Backend │
                          │  Prisma + Redis │
                          └───┬─────────┬───┘
                              │         │
                    ┌─────────▼──┐  ┌───▼──────────┐
                    │ PostgreSQL │  │ Redis Cache  │
                    └────────────┘  └──────────────┘
                              │ mTLS / signed token
                    ┌─────────▼─────────────┐
                    │  Node Agent + Xray    │
                    └───────────────────────┘
```

## Tech stack

| Layer | Choice | Why |
|---|---|---|
| Backend | **NestJS (TypeScript)** | Modular clean architecture, DI, OpenAPI, fast CRUD development |
| Frontend | **Next.js + React** | SSR for subscription page, App Router, large ecosystem |
| UI | **Tailwind CSS + shadcn/ui** | Fast, accessible, customizable admin UI |
| Database | **PostgreSQL** | Reliable relational storage, JSONB, strong consistency |
| Cache / queues | **Redis** | Sessions, rate limiting, BullMQ jobs |
| Agent | **Node.js** | Lightweight, same language as backend, simple deployment |
| Proxy / TLS | **Caddy** | Automatic HTTPS, simple config |
| Containers | **Docker Compose** | Sufficient for 5k users / 20 nodes, simple ops |
| Containers (alt) | **Kubernetes** | `k8s/` Kustomize manifests with Ingress and TLS |

## Repository structure

```text
XreyStudioServer/
├── backend/                 # NestJS API, Prisma schema
│   ├── prisma/schema.prisma
│   └── src/
│       ├── main.ts
│       ├── app.module.ts
│       └── modules/{auth,users,nodes,subscriptions,health}
├── frontend/                # Next.js admin + subscription page
│   └── src/app/{dashboard,sub/[token]}
├── agent/                   # Node agent for Xray nodes
├── k8s/                     # Kubernetes (Kustomize) manifests
├── monitoring/              # Prometheus config, Grafana dashboard and alert rules
├── scripts/                 # backup/restore helpers and cron example docs
├── docs/                    # architecture, install, API
├── .github/workflows/ci.yml # lint, typecheck, build, docker
├── docker-compose.yml
├── Caddyfile
├── install.sh
├── Makefile
├── .env.example
├── README.md                # English
└── README.ru.md             # Russian
```

## Quick start

### Requirements

- Ubuntu 22.04/24.04 or Debian 12, amd64/arm64
- Docker and Docker Compose plugin
- Domain name pointed to the server (for automatic TLS)

Minimum server size (checked by `install.sh` before installation):

| Mode | CPU | RAM | Disk |
|---|---|---|---|
| panel / control / all-in-one | 2 cores | 2 GB (4 GB recommended) | 15 GB |
| node / subscription | 1 core | 512 MB (1 GB recommended) | 5 GB |

The installer refuses to continue below the minimum; use `--skip-checks` to override.

### Install

One command with an interactive menu (language + installation mode):

```bash
curl -fsSL https://raw.githubusercontent.com/HakunaMaruna/XreyStudioServer/main/install.sh | bash
```

Or non-interactively:

```bash
git clone https://github.com/HakunaMaruna/XreyStudioServer.git
cd XreyStudioServer
./install.sh --mode all-in-one --domain your-domain.com --lang en --yes
```

The installer asks for the language (`en`/`ru`) and mode first, generates all secrets, validates DNS and starts the selected services. Use `--dry-run` to preview actions.

### Install modes

| Mode | Description |
|---|---|
| `panel` | Panel only (backend, DB, Redis, Caddy) |
| `node` | Node agent + Xray only |
| `subscription` | Public subscription page only |
| `all-in-one` | Panel, node agent and subscription page on one server |

```bash
./install.sh panel panel.example.com
./install.sh node node1.example.com
./install.sh subscription sub.example.com
./install.sh all-in-one example.com
```

### Makefile

```bash
make install     # run install.sh
make up          # docker compose up -d
make down        # docker compose down
make logs        # follow logs
make update      # pull, rebuild, restart
make backup      # compressed PostgreSQL dump (keeps last 7)
make restore FILE=backups/db-YYYYMMDD-HHMMSS.sql.gz
make monitoring     # start Prometheus + Grafana
make k8s-monitoring # regenerate k8s monitoring ConfigMaps from monitoring/
```

Upgrades: the dashboard shows an available release and can apply it through the optional
`updater` profile (`docker compose --profile updater up -d updater`); without it the same page
shows the manual `make update` command, which rebuilds and restarts and applies the database
schema automatically (`prisma db push`). Node agents are updated from the nodes page over SSH.
Back up first with `make backup`. See [docs/updates.md](docs/updates.md) for update channels,
the updater sidecar and agent updates, and `docs/install.md` for traffic reporting, plan
provisioning and node log setup.

## Configuration

Copy `.env.example` to `.env` and set at least:

```env
DOMAIN=example.com
PANEL_URL=https://example.com
POSTGRES_USER=xss
POSTGRES_PASSWORD=strong-password
POSTGRES_DB=xss
JWT_SECRET=random-64-hex
JWT_REFRESH_SECRET=random-64-hex
ADMIN_EMAIL=admin@example.com
ADMIN_PASSWORD=strong-admin-password
AGENT_TOKEN=random-agent-token
CORS_ORIGIN=https://example.com
```

Optional: `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `WEBHOOK_URL`, `SMTP_HOST`/`SMTP_PORT`/`SMTP_SECURE`/`SMTP_USER`/`SMTP_PASSWORD`/`EMAIL_FROM`/`ALERT_EMAIL_TO`, `SIGNAL_API_URL`/`SIGNAL_PHONE_NUMBER`/`SIGNAL_RECIPIENT`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` (required for Stripe webhooks), `METRICS_TOKEN`, `REDIS_URL` (shared rate limiting; in-memory fallback when unset), `THROTTLE_TTL`, `THROTTLE_LIMIT`, `GRAFANA_PASSWORD`, `BACKUP_DIR`, `BACKUP_KEEP`, `PASSWORD_HASHER` (`argon2id` by default, `bcrypt` to keep new hashes bcrypt), `ALERT_WEBHOOK_TOKEN` (shared secret for Grafana alerts), `AGENT_CA`/`AGENT_CERT`/`AGENT_KEY` (mTLS to agents), `SINGBOX_CONFIG_PATH`/`SINGBOX_BIN`/`SINGBOX_SERVICE` (non-Xray protocols), `XRAY_LOG_PATH`/`SINGBOX_LOG_PATH` (agent log fallback when `journalctl` is unavailable), `NEXT_PUBLIC_UI` (`aurora` to keep the legacy UI; AdminLTE is the default).

## Hidden admin entry (decoy mode)

Set `PANEL_DECOY=true` and `PANEL_ENTRY_PATH=<secret>` (6–64 letters, digits, `-` or `_`)
to make the public address serve a benign welcome page. The panel is then reachable only at
`/<secret>/login`, or from a browser that already completed login — successful login sets an
httpOnly routing cookie. The cookie is **not** an authorization credential: every `/api` request
is still protected by JWT. `/sub/*` subscription downloads and `/api/*` stay unaffected.
If `PANEL_ENTRY_PATH` is missing or invalid, no entry route is exposed (fail closed).

## AdminLTE UI

Since v2.23.2 the frontend uses the AdminLTE shell (`frontend/src/components/adminlte-shell.tsx`)
with a grouped sidebar covering all admin pages, shared cards/tables/buttons and RU/EN labels.
AdminLTE assets are copied into `public/vendor` by the `prebuild` script. The legacy Aurora UI is
kept for compatibility: switch it in the UI or set `NEXT_PUBLIC_UI=aurora` before build; the choice
is stored in `localStorage` under `xss_ui`.

## API

- Swagger UI: `https://<domain>/docs`
- Base path: `/api`

Main endpoints:

```text
POST /api/auth/login
POST /api/auth/refresh
GET  /api/users
POST /api/users
GET  /api/nodes
POST /api/nodes
GET  /api/nodes/:id/health
GET  /api/subscriptions/:token
GET  /api/subscriptions/:token/raw
GET  /api/subscriptions/:token/base64
POST /api/nodes/:id/traffic
GET  /api/nodes/:id/logs
GET  /api/traffic
GET  /api/traffic/chart
GET  /api/traffic/export.csv
GET  /api/audit
GET  /api/audit/export.csv
GET  /api/payments/export.csv
GET  /api/payments/plans
GET  /api/backups
POST /api/backups
POST /api/backups/:name/restore
GET  /api/metrics
POST /api/payments/webhook
GET  /api/health
```

## Subscriptions

Public URL:

```text
https://<domain>/sub/<token>
```

Supported outputs:

- raw links
- base64
- Clash / Clash Meta
- sing-box
- JSON

The format is selected by the client `User-Agent`; the page also provides QR codes and per-platform instructions.
Hysteria2, TUIC and WireGuard clients are exported as native `hysteria2://`, `tuic://` and
`wireguard://` links plus Clash Meta / sing-box proxy entries.

## Security

- HTTPS is mandatory (Caddy).
- JWT access + refresh tokens.
- Password hashing with Argon2id (bcrypt hashes remain valid).
- Global API rate limiting backed by Redis (in-memory fallback) plus stricter limits on login/refresh.
- Production startup refuses insecure defaults: `JWT_SECRET` must be ≥32 chars and `ADMIN_PASSWORD` ≥12 chars.
- Verified Stripe webhook signatures (HMAC-SHA256, 5-minute tolerance).
- CSRF/XSS/SQL-injection/IDOR protections.
- Encrypted node secrets in database.
- mTLS or signed tokens between panel and agent.
- Least-privilege Docker containers.
- Audit logging without plaintext secrets.

### Agent channel

The agent API port is not published to the host (Compose/K8s): agents are reachable only through
the private network. The backend uses `AGENT_BASE_URL` (`http://agent:9090` in Compose) for nodes
without an explicit `agentUrl`; Helm sets it to the in-cluster agent Service automatically.
`install.sh` generates a random `AGENT_TOKEN`, which the agent sends to the panel and the panel
replays as `X-Agent-Secret` for config/log calls (constant-time comparison on both sides).

For agents on other hosts, the node's `agentUrl` must use `https://` in production; terminate mTLS
at a reverse proxy and trust the panel's client certificate there. `ALLOW_PRIVATE_AGENT_URLS=true`
relaxes both the private-host and HTTPS checks and must only be used for trusted private networks.
Internal `AGENT_BASE_URL` stays plain HTTP inside the Compose/K8s network. Subscription tokens are
URL path segments by API design, so subscription responses send `Cache-Control: no-store` and
`Referrer-Policy: no-referrer`; keep access logs private and rotate a token if it leaks.

## Monitoring

- Built-in node metrics: CPU, RAM, disk, traffic, active connections, Xray state.
- Health checks and alerts for offline nodes.
- Prometheus-compatible endpoint: `GET /api/metrics` (set `METRICS_TOKEN` and send `X-Metrics-Token` when exposed).
- Optional Prometheus + Grafana stack via `make monitoring`: Prometheus at `:9091`, Grafana at `:3002` with the pre-provisioned `XreyStudioServer — Overview` dashboard. The Kubernetes manifests ship the same stack; regenerate its ConfigMaps with `make k8s-monitoring` and use `kubectl port-forward` to reach the UIs.
- Provisioned alert rules (`monitoring/grafana/provisioning/alerting/alerts.yml`) cover a down backend, offline nodes, high backend memory and high node CPU. Alerts are sent to `POST /api/notifications/alerts` with `Authorization: Bearer $ALERT_WEBHOOK_TOKEN` and forwarded to Telegram, webhook, SMTP email and Signal. Every alert is persisted in the
`AlertHistory` table and can be reviewed on the **Alerts** page (`/alerts`), which also shows which
channels are configured. See `docs/monitoring.md` for channel setup.

## Backup and restore

```bash
make backup
make restore FILE=backups/db-20260101-120000.sql.gz
```

Backups are gzip-compressed PostgreSQL dumps stored in `backups/`; `BACKUP_DIR` sets the directory and `BACKUP_KEEP` controls retention (default 7). Admins can also create, download, delete and restore snapshots from the **Backups** page (`/backups`); restore requires an explicit confirmation. The backend image includes `postgresql-client` and Compose mounts `./backups` into the container, so CLI and UI share the same files. See `docs/backup.md` for the UI workflow, a cron example and off-site copying.

### Terminal menu (`xss`)

On panel hosts (`panel`, `all-in-one`, `control`) the installer links `/usr/local/bin/xss`
to `scripts/xss`. Run:

```bash
xss start
```

The menu shows recent snapshots with UTC time, event, size and file, and provides snapshot
creation, restore, update, reinstall, status, logs and service controls. It uses plain ANSI
colours and does not require `whiptail`, `dialog` or `gum`.

```bash
xss snapshots          # date, time (UTC), event, size
xss backup             # encrypted when BACKUP_ENCRYPTION_KEY is set
xss restore [NAME]     # pre-restore snapshot, temp DB and safe swap
xss status
xss logs backend
```

Restore creates a `pre-restore` snapshot, imports into a temporary database and swaps the
databases only after a successful import. If the panel fails to start, the old database is kept
as `xss_prev_*` and its name is printed.

With `BACKUP_ENCRYPTION_KEY` set, `xss` encrypts through the backend and requires the default
`./backups` mount and the `backend` service. If encryption cannot run, it fails instead of
leaving an unencrypted snapshot. `make backup` and `scripts/backup.sh` remain plaintext.

See [Terminal CLI](docs/cli.md) for every command, snapshot events, troubleshooting and manual
symlink installation.

## Protocol adapters

Xray-core handles VLESS, VMess, Trojan and Shadowsocks. Hysteria2, TUIC and WireGuard are
generated as a separate [sing-box](https://sing-box.sagernet.org/) config because Xray does not
implement them. The panel sends a dual config (`xray` + `singbox`) to the agent, which validates
each engine (`xray run -test` / `sing-box check`) and restarts the corresponding service. Install
`sing-box` on nodes that use these protocols; nodes without external inbounds keep the legacy
single-engine Xray config. Subscription exports include native links for all three protocols.

## Kubernetes

`k8s/` contains Kustomize manifests for PostgreSQL, Redis, API, panel, agent, Ingress and a
Prometheus + Grafana stack with the provisioned XSS dashboard and alerts. Regenerate the monitoring
ConfigMaps after changing anything in `monitoring/` (`make k8s-monitoring` or
`node k8s/generate-monitoring.mjs`). See `k8s/README.md` for image builds, secrets, apply and
port-forward steps. It is an alternative to Compose, not an additional requirement.

## Development

```bash
# backend
cd backend && npm install && npm run start:dev

# frontend
cd frontend && npm install && npm run dev

# agent
cd agent && npm install && npm start
```

## Documentation

Start with the [docs index](docs/README.md), the [operator UI guide](docs/user-guide.md), and the [process diagrams](docs/processes.md).
Full guides live in [`docs/`](docs/):

- [Installation](docs/install.md) — deployment modes, verification checklist and rollback.
- [Node onboarding](docs/node-onboarding.md) — connect an agent and verify traffic.
- [Subscriptions and test connection](docs/test-connection.md) — formats, HWID limits and client setup.
- [Backup and restore](docs/backup.md) — AES-256-GCM encryption and S3/R2.
- [Terminal CLI](docs/cli.md) — `xss start`, snapshots with events, restore and reinstall.
- [Updates](docs/updates.md) — release checks, the updater sidecar and agent updates.
- [Operator UI guide](docs/user-guide.md) — extended, illustrated walkthrough of every screen
  (login, users, subscriptions, backups, settings, security, billing, cluster).
- [API reference](docs/api.md) and [MCP](docs/mcp.md).
- [Billing and PRO](docs/billing.md) and [Cloud accounts](docs/cloud.md).
- [Cluster architecture](docs/cluster.md) and [HA runbook](docs/cluster-runbook.md).
- [Runbooks](docs/runbooks/) — incidents, restore drills and load tests.
- [Roadmap](docs/ROADMAP.md) — completed and planned work.
- [Privacy policy](docs/PRIVACY.md) and [Terms of service](docs/TERMS.md).

![Login screen](docs/screenshots/login.png)

All illustrations live in [`docs/screenshots/`](docs/screenshots/) and
[`frontend/public/docs/`](frontend/public/docs/) (the latter are served by the in-app
`/docs` page and referenced as `/docs/diagrams/*.svg`).

Public documentation is also server-rendered at `/docs` with `robots.txt`, `sitemap.xml`,
canonical links and Open Graph metadata. Set `NEXT_PUBLIC_SITE_URL` to your external origin.

## Testing and CI

- `cd backend && npm run typecheck && npm run lint && npm test && npm run build && npm run test:e2e`
- `DATABASE_URL=postgres://xss:xss@127.0.0.1:5432/xss_e2e npm run test:e2e:pg` — API tests against a real PostgreSQL database (the schema is pushed automatically; use a disposable DB).
- `cd frontend && npm run lint && npm run build`
- Docker image build.
- GitHub Actions (`.github/workflows/ci.yml`) runs lint, typecheck, unit tests, both e2e suites (with a PostgreSQL 16 service container), builds and the Compose build.

## Roadmap

- Scheduled backups and retention policies configurable from the UI.
- Advanced reporting by organization and per-protocol traffic breakdowns.
- Helm chart and examples for an existing cluster Prometheus/Operator.

## License

[GNU Affero General Public License v3.0 or later](LICENSE) (`SPDX-License-Identifier: AGPL-3.0-or-later`).

XreyStudioServer is free software. If you modify it and make the modified
version available to users over a network, AGPL section 13 requires you to
offer those users the Corresponding Source of your version. See [NOTICE](NOTICE)
and [docs/IP-POLICY.md](docs/IP-POLICY.md) for the full policy, third-party
components and instructions for verifying signed release bundles.
