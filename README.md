# LedgerBull

**A real-time crypto paper-trading and risk platform, built as small services in C++, Java and Python.**

LedgerBull reads live crypto prices, checks every order against risk limits, matches it in a C++ order book, saves each order and trade record, and keeps positions and profit up to date. A kill switch stops trading on a symbol when the daily loss limit is crossed.

> **Scope.** This is a demo platform. Prices come from Coinbase's public market feed, but no real asset is ever bought or sold. All trading is paper trading with demo money.

[![Lint & Static Analysis](https://github.com/dylan1011/LedgerBull/actions/workflows/lint.yml/badge.svg)](https://github.com/dylan1011/LedgerBull/actions/workflows/lint.yml)
[![Security Scan](https://github.com/dylan1011/LedgerBull/actions/workflows/security-scan.yml/badge.svg)](https://github.com/dylan1011/LedgerBull/actions/workflows/security-scan.yml)
[![Container images](https://github.com/dylan1011/LedgerBull/actions/workflows/images.yml/badge.svg)](https://github.com/dylan1011/LedgerBull/actions/workflows/images.yml)

---

## Contents

1. [Live demo](#live-demo)
2. [Features](#features)
3. [Architecture](#architecture)
4. [Tech stack](#tech-stack)
5. [Quick start](#quick-start)
6. [Configuration](#configuration)
7. [Operations](#operations)
8. [Security](#security)
9. [CI/CD](#cicd)
10. [Testing and verification](#testing-and-verification)
11. [Repository layout](#repository-layout)
12. [Project status and roadmap](#project-status-and-roadmap)
13. [Documentation](#documentation)
14. [License](#license)

---

## Live demo

The website and a browser-only trading demo are hosted on Vercel. The link is in this repository's **About** section.

- **Website:** product overview, API docs and help center.
- **`/trade`:** a trading screen you can try without any setup. Use the demo account, or sign up with any email.
- **How it differs from the full system:** the hosted demo runs a small matching engine **inside your browser** with simulated prices, so it needs no servers. The full system in this repository (C++ engine, Java services, databases, live prices) runs locally or in a GitHub Codespace, see [Quick start](#quick-start).
- Demo accounts live only in your browser. Do not use a real password there.

---

## Features

| Area | What it does |
|------|--------------|
| Market data | Streams live prices over a secure websocket, stores ticks in TimescaleDB, keeps the latest price in Redis. Reconnects with backoff. |
| Matching engine | C++17 order book with price-time priority, limit and market orders, partial fills and O(1) cancels. Every event is written to an append-only log, and the book is rebuilt from it after a crash. |
| Orders | Each order is saved before it is sent to the engine. Clear states (NEW, PARTIALLY_FILLED, FILLED, CANCELLED, REJECTED, UNKNOWN). Query, filter and cancel APIs. The same order id is never placed twice. |
| Positions and profit | Net position per symbol, realized profit with FIFO lots, unrealized profit from the live price. Money is kept as whole-number ticks, so there is no rounding drift. |
| Risk | Pre-trade checks (size, notional, position limit, price distance) and a post-trade monitor. A per-symbol kill switch trips when **today's** realized loss (UTC day) crosses the limit, and only an admin can clear it. |
| Signals | A Python service builds 1-minute bars and features, scores each symbol with a logistic-regression model checked against a simple baseline, and answers UNAVAILABLE when data is missing or stale. |
| Strategy runner | Optional, off by default. Turns signals into paper orders that go through the same execution path and risk checks as manual orders. |
| Security | HTTPS gateway, JWT sign-in with roles, mutual TLS between execution and the engine, per-user rate limits, an internal service token between services. |
| Reliability | Circuit breakers, deadlines and timeouts on every remote call, fail-closed risk checks, a supervised engine that restarts and replays its log, clean 503 answers with `Retry-After`. |
| Observability | Prometheus metrics, a Grafana dashboard, OpenTelemetry traces in Tempo, JSON logs in Loki, alert rules in Alertmanager. |
| Chaos and load testing | Toxiproxy network faults, k6 load tests with latency and error targets, seeded random chaos runs, and safety checks that orders, trade records, positions and the engine book still agree. |
| Deployment and backups | A container image for every service, a one-command container stack, images scanned and published by CI, database and engine-log backups with a tested restore. |

---

## Architecture

```mermaid
flowchart LR
    U[Web client / API user] -->|HTTPS + JWT| GW[API gateway<br/>Spring Cloud Gateway :8080]
    GW --> AUTH[auth-service<br/>users, JWT :8085]
    GW --> EX[execution-service<br/>orders, pre-trade risk :8082]
    GW --> POS[position-service<br/>positions, PnL, kill switch :8083]
    GW --> MD[market-data-service<br/>live prices :8081]
    GW --> SIG[strategy-signal-service<br/>Python signals :8084]
    EX -->|gRPC + mTLS| ME[matching engine<br/>C++17 :50051]
    EX <-->|position check / trade records| POS
    SIG -->|paper orders| EX
    MD --> TS[(TimescaleDB)]
    MD --> R[(Redis)]
    EX --> PG1[(Postgres<br/>orders, users)]
    AUTH --> PG1
    POS --> PG2[(Postgres<br/>positions, risk)]
    ME --> LOG[(event log)]
    EUR[Eureka<br/>service discovery] -.- GW
```

**One order, end to end:** the gateway checks the token and the rate limit. Execution saves the order and runs the pre-trade checks; it asks position-service for the current position and rejects the order if it cannot get it. The engine matches the order and logs the event. Execution saves the trade records, and position-service pulls them, updates positions and profit, and runs the post-trade risk monitor.

**Design choices:**
- The engine's event log is the source of truth for the order book. The in-memory book is a fast view that can always be rebuilt.
- Execution and positions have separate databases, so each service owns its own data.
- Risk checks fail closed: no position data or no price means the order is rejected.
- More detail: [docs/PROJECT.md](docs/PROJECT.md) and [ADR-001](docs/adr/ADR-001-tech-stack.md).

---

## Tech stack

| Layer | Technology |
|-------|------------|
| Matching engine | C++17, gRPC, Protocol Buffers, CMake |
| Services | Java 21, Spring Boot 3.5, Spring Cloud (Gateway, Eureka), Resilience4j, Flyway, Maven |
| Signals | Python 3.13, FastAPI, NumPy, scikit-learn, SQLite |
| Data | PostgreSQL 16, TimescaleDB, Redis 7 |
| Frontend | Next.js, React, TypeScript, Tailwind CSS (hosted on Vercel) |
| Observability | Prometheus, Grafana, OpenTelemetry, Tempo, Loki, Grafana Alloy, Alertmanager |
| Testing | JUnit 5, Testcontainers, pytest, k6, Toxiproxy |
| Delivery | Docker, Docker Compose, GitHub Actions, GitHub Container Registry, Trivy, TruffleHog |

---

## Quick start

The easiest way is a **GitHub Codespace** (4-core / 16 GB). The dev container installs Java 21, Maven, Python, Docker, CMake and gRPC. Step by step: [docs/CODESPACES.md](docs/CODESPACES.md).

### Option A: dev stack (development and the full test suite)

```bash
tools/stack.sh up          # makes dev certs and secrets, builds, starts everything in order
tools/stack.sh status      # which services answer
tools/verify-all.sh        # unit tests + live end-to-end checks
tools/stack.sh down        # stop (data is kept)
```

### Option B: container stack (every service in Docker)

```bash
tools/stack.sh down        # the two stacks use the same ports
tools/deploy.sh up         # builds the images, starts all containers, waits until all are healthy
tools/deploy.sh verify     # end-to-end checks through the HTTPS gateway
tools/deploy.sh down       # stop (data volumes are kept)
```

In the container stack only the gateway is published (`127.0.0.1:8080` HTTPS and `127.0.0.1:9080` metrics). Databases, Redis, the engine and the backends are reachable only on the private container network.

### Try the API

```bash
set -a; source certs/dev-secrets.env; set +a     # made on first start, gitignored

TOKEN=$(curl -s --cacert certs/ca.crt -X POST https://localhost:8080/api/auth/login \
  -H 'Content-Type: application/json' \
  -d "{\"username\":\"admin\",\"password\":\"$LEDGERBULL_ADMIN_PASSWORD\"}" \
  | python3 -c 'import json,sys; print(json.load(sys.stdin)["access_token"])')

# Place a paper order, then read positions
curl --cacert certs/ca.crt -H "Authorization: Bearer $TOKEN" -X POST https://localhost:8080/api/execution/orders \
  -H 'Content-Type: application/json' \
  -d '{"order_id":"1001","symbol":"BTC-USD","side":"BUY","type":"MARKET","quantity":1}'
curl --cacert certs/ca.crt -H "Authorization: Bearer $TOKEN" https://localhost:8080/api/positions
```

Full API reference: [docs/PROJECT.md](docs/PROJECT.md) and the website's API docs page.

### Run the website locally

```bash
cd frontend && npm ci && npm run dev    # http://localhost:3000
```

---

## Configuration

All settings come from environment variables with safe defaults. The most useful ones:

| Variable | Default | Service | Meaning |
|----------|---------|---------|---------|
| `RISK_LOSS_WINDOW` | `daily` | position | `daily`: the loss limit counts today's realized loss (UTC). `total`: all realized loss since the start. |
| `STRATEGY_ENABLED` | `false` | signal | Lets the strategy runner place paper orders. |
| `STRATEGY_ALLOW_SHORT` | `false` | signal | Allows the runner to go short. |
| `RATE_LIMIT_ORDERS_PER_MINUTE` | `30` | gateway | Orders per user per minute. |
| `TRACING_SAMPLE_PROBABILITY` | `1.0` | Java services | Share of requests that are traced. |
| `ENGINE_DEADLINE_MS` | `2000` | execution | Deadline for each call to the matching engine. |
| `LB_BACKUP_KEEP` | `7` | `tools/backup.sh` | How many backups to keep. |

**Secrets** (JWT secret, internal service token, admin password, keystore and database passwords) are generated by `tools/gen-dev-certs.sh` into `certs/dev-secrets.env`, which is gitignored. They are never written in a config file or committed.

---

## Operations

| Task | Command |
|------|---------|
| Start / stop the dev stack | `tools/stack.sh up` / `tools/stack.sh down` |
| Start / check / stop the container stack | `tools/deploy.sh up` / `tools/deploy.sh verify` / `tools/deploy.sh down` |
| Follow a service's logs | `tools/stack.sh logs execution` or `tools/deploy.sh logs execution` |
| Back up trading data | `tools/backup.sh` (writes `backups/<UTC time>/`) |
| Restore a backup | `tools/restore.sh latest --yes` |
| Check that all data agrees | `tools/chaos.sh check` |
| Clear a kill switch (admin) | `POST /api/positions/{symbol}/risk/reset` with `{"confirm": true}` |
| Wipe dev trading data | `tools/stack.sh reset-data --yes` |
| Dashboards | Grafana at `http://localhost:3001` (admin password in `certs/dev-secrets.env`) |

**Backups.** A backup holds the three databases (orders, users, positions and risk) as `pg_dump` files plus the engine's event log, with SHA-256 checksums. The gateway is paused for the few seconds it takes, so the orders and the order book always match. A restore checks every checksum first, restores the databases, puts the event log back and starts the stack. The engine replays the log, so the order book is the one from backup time. Market prices are not backed up; they are read again from the public feed.

---

## Security

- HTTPS on the gateway, and mutual TLS between execution-service and the matching engine with a private dev CA.
- JWT sign-in (BCrypt password hashes, 60-minute tokens). Traders and admins have different rights.
- Backends accept calls only with the internal service token, and the gateway strips identity headers sent by clients.
- Per-user rate limits in Redis.
- Containers run as non-root users. In the container stack only the gateway is published, on localhost.
- No secrets in the repository: `certs/` and `backups/` are gitignored, and CI scans every commit with TruffleHog.
- Dev certificates are self-signed. A real deployment would use a real CA and a secret manager.

To report a security problem, please open a private security advisory on GitHub instead of a public issue.

---

## CI/CD

Three GitHub Actions workflows run on pull requests and on `main`:

| Workflow | Checks |
|----------|--------|
| **Lint & Static Analysis** | cppcheck (C++), SpotBugs (Java), ESLint (frontend), ruff and pytest (Python) |
| **Security Scan** | Trivy on dependencies, config and the market-data image (HIGH/CRITICAL fails the build), TruffleHog secret scan |
| **Container images** | Builds all 8 service images and scans each with Trivy (HIGH/CRITICAL fails the build). On `main` it publishes them to GitHub Container Registry as `ghcr.io/dylan1011/ledgerbull-<service>`, tagged with the commit SHA and `latest`. |

Base-image CVEs that cannot be fixed in this repository are listed in [`.trivyignore`](.trivyignore), each with a reason and a review date. Third-party actions are pinned to commit SHAs. Old red runs in the history ran on older code and cannot change now.

---

## Testing and verification

| Command | What it checks | Time |
|---------|----------------|------|
| `tools/verify-all.sh --static-only` | Config and repository rules, no stack needed | seconds |
| `tools/verify-all.sh` | Unit tests for every service, then live end-to-end checks | 5-10 min |
| `tools/verify-all.sh --skip-build --resilience` | Failure drills: crash and stop each part, check fail-fast and recovery | 5-7 min |
| `tools/verify-all.sh --skip-build --observability` | Metrics, dashboard, traces, logs and one alert | about 2 min |
| `tools/verify-all.sh --skip-build --chaos` | Network faults, load targets, a random chaos run, data safety checks | 10-12 min |
| `tools/verify-all.sh --skip-build --backup` | Backup, tampered backup refused, restore, data agrees again | 4-6 min |
| `tools/deploy.sh verify` | The container stack end to end through the HTTPS gateway | under 1 min |

---

## Repository layout

```
.
├── services/
│   ├── matching-engine/           C++17 order book, matching, event log, gRPC server
│   ├── execution-service/         orders, pre-trade risk, engine client
│   ├── position-service/          positions, FIFO profit, post-trade risk, kill switch
│   ├── market-data-service/       live price feed, TimescaleDB, Redis cache
│   ├── auth-service/              users and JWT sign-in
│   ├── api-gateway/               HTTPS entry point, JWT, rate limits, routing
│   ├── eureka-server/             service discovery
│   ├── strategy-signal-service/   Python signals and the optional strategy runner
│   └── config-server/             central config (not used yet)
├── frontend/                      Next.js website and the /trade demo (Vercel)
├── deploy/                        container stack: every service in Docker
├── infra/                         databases and Redis for the dev stack
├── observability/                 Prometheus, alerts, Grafana, Loki, Tempo, Alloy
├── chaos/                         Toxiproxy links and the k6 load script
├── tools/                         run, verify, deploy, backup, restore and chaos tools
├── docs/                          project guide, Codespaces guide, ADRs, project documents
└── .github/workflows/             CI: lint, security scan, container images
```

---

## Project status and roadmap

All 12 planned phases are done.

| Phase | Scope | Status |
|-------|-------|--------|
| 0-1 | Project setup, Spring Cloud base, live market data | Done |
| 2-3 | Matching engine, execution, order lifecycle | Done |
| 4-5 | Positions and profit, risk engine, kill switch | Done |
| 6-7 | AI/ML signals, full pipeline with the strategy runner | Done |
| 8 | Security (HTTPS, mTLS, JWT, rate limits) | Done |
| 9 | Reliability (breakers, timeouts, fail-closed, self-healing engine) | Done |
| 10 | Observability (metrics, traces, logs, alerts) | Done |
| 11 | Chaos and load testing | Done |
| 12 | Containers, image pipeline, backups, daily loss limit, hosted demo | Done |

**Known limits, on purpose:**
- Execution and position services keep some state in memory (a position cache, the risk monitor's breach memory, the trade-record poller). They are safe as one instance each, which is how they run here. Running more than one copy needs a shared cache and leader election first.
- The matching engine is single-threaded, and there is no multi-node failover; that needs multi-node infrastructure.
- Risk limits are set in two `application.yml` files (execution and position).

**Next steps:**
- Kubernetes manifests and Helm charts, once the in-memory state above is shared.
- Spring Boot 4 upgrade (removes the Spring CVE entries in `.trivyignore`).
- Smaller base images for the Java services.
- Scheduled backups with off-machine storage.

---

## Documentation

- [docs/PROJECT.md](docs/PROJECT.md): the full developer guide (flow, services and ports, APIs, risk rules, how to run, CI policy, pitfalls, issue register).
- [docs/CODESPACES.md](docs/CODESPACES.md): run and verify everything in a GitHub Codespace.
- [docs/adr/](docs/adr/): architecture decision records.
- `docs/LedgerBull.docx`: the complete project document with the system design.
- `docs/LedgerBull-Development-Story-and-Issues.docx`: the build story, phase by phase, with the issues found and fixed.

---

## License

No open-source license has been chosen yet, so all rights are reserved by the author. You are welcome to read the code and run it for evaluation. Please ask before reusing it.
