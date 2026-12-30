# LedgerBull

**LedgerBull** is a real-time trading and risk platform. It takes in live market data, checks and matches orders with a fast engine, tracks each order from start to finish, and works out your positions and profit or loss. Later phases will add risk checks. It is built as separate small services in C++, Java, and Python.

> **Scope note:** This is a demo platform built on free tools. It uses real market data and a real matching engine, but it does **not** place real trades (real trades need a broker license). The goal is to show good engineering and the real shape of a trading system.

---

## Status

**Done and tested up to Phase 5.** The full path works end to end: live price comes in, the order is checked against pre-trade risk limits, the C++ engine matches it, the order and fills are saved, the order state is tracked on both sides, you can query and cancel it, positions/PnL are worked out, and post-trade risk monitoring can trip a per-symbol kill switch on a realized-loss breach.

| Phase | What it covers | Status |
|-------|----------------|--------|
| 0 | Project setup and tooling | ✅ Done |
| 1 | Spring Cloud base + live market data | ✅ Done |
| 2 | Matching engine (order book, matching, crash recovery, gRPC) + execution | ✅ Done |
| 3 | Order lifecycle — state machine, saving, query and cancel | ✅ Done |
| 4 | Positions and profit (net position, FIFO realized PnL, live unrealized PnL, query endpoints) | ✅ Done |
| 5 | Risk engine — pre-trade checks (5A/5B), post-trade monitor (5E), loss-limit kill switch (5F) | ✅ Done |
| 6 | AI/ML signals (Python) | ✅ Done |
| 7 | Full pipeline (data → decision → execution → risk) | ✅ Done |
| 8 | Security hardening (TLS/mTLS, auth, rate limiting) | ✅ Done |
| 9 | Reliability (circuit breakers, failover, graceful fallback) | ✅ Done |
| 10 | Observability (metrics, tracing, logs, alerts) | ✅ Done |
| 11 | Chaos / resilience testing (network faults, load SLOs, random chaos runs, safety checks) | ✅ Done |
| 12 | Deployment and backups | ⬜ Planned |

---

## Documentation

Full documents live in the [`docs/`](docs/) folder:

- **[PROJECT.md](docs/PROJECT.md)** — developer handoff guide: end-to-end flow, services/ports, APIs, risk, how to run, CI/security policy, pitfalls, and first-week onboarding.
- **LedgerBull.docx** — the complete project document: concept, problem, proposed solution, full system design and architecture (with a color-coded diagram), data model, API reference, PnL math, key design decisions, cost, roadmap, and glossary.
- **LedgerBull-Development-Story-and-Issues.docx** — the build story phase by phase, every real bug faced and how it was fixed, and an FAQ of common questions about the project.
- **adr/** — Architecture Decision Records (e.g. tech stack).

---

## Tools and technologies

**Languages and frameworks**
- **C++17** — the matching engine core (fast, no garbage collector on the hot path).
- **Java 21 + Spring Boot 3.x** — the web services (execution, positions, market data, gateway).
- **Python** — the strategy-signal service: Phase 6 signals (FastAPI, NumPy, scikit-learn) and the Phase 7 strategy runner, with SQLite for durable signal and decision history.

**Data**
- **PostgreSQL 16** — saves orders and fills; a separate database saves positions and lots.
- **TimescaleDB** — stores time-series market data.
- **Redis** — cache for the latest price; the position service reads it for unrealized PnL.
- **Flyway** — runs database schema migrations.

**Service communication**
- **gRPC + Protocol Buffers** — fast, typed link between the Java services and the C++ engine.
- **Spring Cloud** — Eureka (service discovery), Config Server, API Gateway.

**Build and run**
- **Docker + Docker Compose** — run the databases and services in containers.
- **Maven** — build the Java services.
- **CMake** — build the C++ engine.

**CI/CD — GitHub Actions**
Every push runs two workflows:
- **Lint & Static Analysis**
  - **cppcheck** — static analysis for the C++ engine.
  - **SpotBugs** — static analysis for the Java code.
  - **ESLint** — lint for the frontend.
- **Security Scan**
  - **Trivy** — dependency and container vulnerability scanning (filesystem + Docker image CVEs).
  - **TruffleHog** — scans for leaked secrets (API keys, passwords).
  - *(OWASP Dependency-Check was removed because its NVD feed was too slow/unreliable in CI; Trivy covers dependency CVEs.)*

**Planned for later phases** (listed to show the plan, not yet built): Kubernetes + Helm (scaling). The Next.js + TypeScript + Tailwind website has an overview page, API docs and a help center.

---

## A note on the CI checks (please read)

Every push runs the two workflows above. In the run history you will see some old runs marked red. Here is the honest reason, in simple words:

- Old runs are **frozen**. They ran on the code as it was at that time, so they cannot turn green now.
- The red runs came from two things: a few C++ static-analysis **style hints** (now fixed), and known **CVEs inside the base image** `eclipse-temurin:21-jre` (the Java runtime image), not my own code.
- The base-image CVEs **cannot be fixed by me directly** — only by the upstream image being rebuilt. So they are listed, with a reason and a date, in [`.trivyignore`](.trivyignore). This is normal, accepted practice for vulnerabilities you cannot patch yourself.
- Trivy scans the **whole image on every push**, so even a docs-only commit will re-report the same base-image CVEs.
- **My own code and my own dependencies scan clean.** The findings are all upstream.

Later, in Phase 8 (security hardening), I plan to move to a smaller base image (distroless/chiselled) that ships only the Java runtime and the app. That removes most of these base-image CVEs at the source.

---

## What is built so far

**Phase 0 — Setup.** Monorepo layout, tooling checks, Spring Cloud service skeletons.

**Phase 1 — Base + live market data.**
- Spring Cloud stack: Eureka (service discovery), Config Server, API Gateway.
- The Market Data Service takes in **live crypto prices** over a secure `wss://` websocket and stores them in **TimescaleDB**, with **Redis** as a cache.
- Made robust: the websocket reconnects with backoff; if Redis is down the service still works (it reads from TimescaleDB); inserts are batched; old data is cleaned up.
- Security from day one: secure feed, CI vulnerability scanning (Trivy + TruffleHog), no secrets in the repo.

**Phase 2 — Matching engine + execution.**
- **Matching engine** (C++17, `services/matching-engine/`), in four layers:
  - *Order book* — price-time priority, ordered maps per side, FIFO queue per price level, and an index for O(1) cancels. Prices are integer ticks (no floating point).
  - *Matching* — limit and market orders, partial fills, multi-level sweeps, maker-price execution.
  - *Crash recovery* — event sourcing: an append-only write-ahead log; the book is rebuilt by replaying the log on startup.
  - *gRPC server* — exposes the engine on the network (`ledgerbull.api.MatchingEngine`).
- **Execution Service** (Java/Spring Boot) — checks orders, sends valid ones to the C++ engine over gRPC, returns fills. Registered in Eureka.

**Phase 3 — Order lifecycle.**
- **PostgreSQL** (separate from the market-data TimescaleDB) saves orders and fills, with Flyway migrations.
- **Order state machine** — NEW → PARTIALLY_FILLED → FILLED, plus CANCELLED and REJECTED, with only valid moves allowed.
- **Save first** — every accepted order is saved before the engine call, so if the engine is down or rejects, the order is REJECTED and never silently lost.
- **Both sides tracked** — when a taker order hits resting maker orders, both the taker and the makers get their status and quantities updated, and maker fills add up correctly across many matches.
- **Query and cancel** — `GET /orders/{id}` (with fills), `GET /orders?symbol=&status=` (filtered, paged), and a guarded cancel (only NEW/PARTIALLY_FILLED → CANCELLED). Prices are shown human-readable; stored as integer ticks.

**Phase 4 — Positions and profit.**
- **Own position service** with its own PostgreSQL database, separate from execution. The parts stay independent: execution records *what happened*; positions work out *what you hold and what it is worth*.
- **Safe fill ingestion** — pulls fills from the execution service and records each one only once (a `processed_fills` guard stops double-counting on retries), so positions never drift.
- **Signed net position** — net quantity per symbol (positive = long, negative = short), taken from the taker side of each trade.
- **Realized profit with FIFO lots** — each buy opens a lot (quantity at a cost price); each sell uses the oldest lots first, and realized PnL = (sell price − lot price) × quantity. Recompute replays all fills from scratch and gives the same result every time.
- **Unrealized profit from the live price** — the "paper" profit on lots you still hold, worked out at read time as (current price − lot price) × remaining quantity. The current price is read from the Redis latest-price cache. It is never stored (it changes every tick), and if the price is missing it returns `null`, never a wrong 0.
- **Money as integer ticks** — all money is stored and computed as whole numbers (no floating-point drift), turned into decimals only for display.
- **Query endpoints** — `GET /api/positions` (all symbols) and `GET /api/positions/{symbol}` return net quantity, realized PnL, and unrealized PnL together (with human-readable forms). Both go through one shared builder, so the list and the single-symbol response always match.

**Phase 5 — Risk engine.**
- **Pre-trade checks (5A/5B)**, in `execution-service`'s `RiskEngine`: order size, notional (USD), projected net position per symbol, and fat-finger price-distance — evaluated before an order reaches the matching engine, fail-closed when a dependency (position data, market price) is unavailable.
- **Post-trade monitor (5E)**, in `position-service`'s `PostTradeRiskMonitor`: runs on every recompute, detects position-limit and realized-loss breaches, and records them to a durable `risk_events` audit table (idempotent — no duplicate events for an unchanged ongoing breach).
- **Loss-limit kill switch (5F)**: a per-symbol `symbol_risk_status` row (ACTIVE/KILLED) trips automatically when realized loss breaches the configured limit; execution's pre-trade check reads this and blocks the halted symbol. Clears **only** via a deliberate manual `POST /api/positions/{symbol}/risk/reset` call (`{"confirm": true}`) — there is no automatic recovery when losses improve.
- Risk logic for both pre-trade and post-trade lives directly in `execution-service` and `position-service` rather than a separate `risk-service` — see the repository-layout note below.

**Phase 6 — AI/ML signals (Python).**
- New `strategy-signal-service` (FastAPI, port 8084) reads recent prices through the market-data API, builds 1-minute bars and features (returns, moving-average gap, RSI, volatility, z-score), and scores each symbol with a logistic-regression model trained walk-forward on the last day of data.
- The model is only used when it clearly beats a simple baseline on held-out data; otherwise the rule-based baseline is used, and every response says which one and shows the accuracy numbers.
- Fail-closed: if market data is missing, too short or stale, the signal is `UNAVAILABLE` with a reason, never a made-up HOLD. The latest signal is also cached in Redis at `signal:latest:{symbol}`.
- Scoring itself never places orders. Turning signals into orders is the Phase 7 runner below.

**Phase 7 — Full pipeline (data → decision → execution → risk).**
- A strategy runner inside `strategy-signal-service` reads each fresh signal, decides, and sends a MARKET order **through execution-service**, so every pre-trade check and the kill switch still decide last. It never talks to the matching engine.
- **Off by default.** Nothing trades until `STRATEGY_ENABLED=true`. While off, `POST /api/strategy/run-once` is a dry run and a live run is refused (409).
- **Long-only by default.** A SELL only sells what you hold. `STRATEGY_ALLOW_SHORT=true` allows going short, down to `-STRATEGY_MAX_POSITION`.
- Its own guards before any order: signal must be OK, not an anomaly, not HOLD, and confident enough; position must be readable (fail closed) and the symbol not killed; a cooldown and an hourly order cap stop churning.
- Every decision (HOLD, SKIP, ORDER, DRY_RUN) is saved with its reason, and every signal is saved too. Both survive restarts (SQLite). Orders carry `source: STRATEGY` (manual orders are `MANUAL`).
- Position-service fixes that came with it: one bulk read of trade records instead of one call per order, trade records keyed by execution's own fill id (identical trades no longer merge), and short lots with correct realized PnL when a short is covered.

**Phase 8 — Security hardening.**
- **Sign-in:** new `auth-service` (port 8085, own database `ledgerbull_auth`) stores users with BCrypt password hashes and issues short-lived signed tokens (JWT, HS256, 60 minutes). Self sign-up gives the TRADER role; the ADMIN user comes only from env vars.
- **Gateway checks every request:** no token, a bad signature, the wrong issuer or an expired token gets 401. Admin-only actions (clear a kill switch, rebuild positions, force a strategy run) get 403 for traders.
- **HTTPS on the gateway (port 8080)** and **mutual TLS between execution-service and the C++ matching engine**: the engine only accepts a client that shows a certificate signed by our CA. `tools/gen-dev-certs.sh` makes the dev CA, the certs and random dev secrets in `certs/` (gitignored).
- **Rate limits per user in Redis:** 30 orders/minute, 300 other calls/minute, 10 sign-in attempts/minute per IP. Over the limit returns 429 with `Retry-After`.
- **Backends only trust the gateway:** execution, position, signal and auth services reject `/api` calls without the internal service token. The gateway strips any identity headers a client sends and adds its own (`X-Auth-User`, `X-Auth-Roles`).

**Phase 9 — Reliability.**
- **Circuit breakers (Resilience4j)** on every call that can hang: execution → engine, execution → position, position → execution, and one per backend at the gateway. After repeated failures a breaker opens and calls fail at once with a clear message, then a trial call closes it again when the service is back. The Python service has its own small breaker for market-data, position and execution calls.
- **Deadlines and timeouts:** every gRPC call to the engine has a 2 s deadline; Redis calls give up after 500 ms; the gateway has connect and read timeouts.
- **Fail closed, never guess:** no position or no market price means the order is rejected. A submit that timed out is marked `UNKNOWN` (it may be on the book), not "rejected", and a background job settles it once the engine answers.
- **Self-healing engine:** the matching engine runs under a supervisor that restarts it after a crash; it replays its event log, so resting orders come back. On stop it drains in-flight calls first.
- **Graceful degradation:** with the engine down, order history still reads; with execution down, positions still read; with auth down, signed-in users keep working; with Redis down, the gateway still serves (rate limit fails open) while risk fails closed. A down backend gives a clean 503 JSON with `Retry-After`, never a 500.
- **Health probes:** `/actuator/health` shows each breaker's state; `/actuator/health/liveness` and `/readiness` are on.
- **Failure drills:** `tools/verify-all.sh --resilience` breaks one part at a time (crash, stop, Redis down) and checks both the degraded behaviour and the recovery.

**Phase 10 — Observability.** Started with the rest of the stack by `tools/stack.sh up` (all free, local Docker):
- **Metrics (Prometheus, every 5 s):** each service exposes `/actuator/prometheus` (the Python service `/metrics`). Besides HTTP, JVM and database metrics there are trading ones: orders by result and reject reason, matching-engine call latency per gRPC method, circuit breaker state, kill-switch trips and halted symbols, gateway 429s, market price age, signals and strategy decisions.
- **Dashboard (Grafana, http://localhost:3001):** the *LedgerBull overview* dashboard shows orders, reject reasons, latency percentiles, breakers, service health, errors, signals and recent warnings in one screen. Password: `GRAFANA_ADMIN_PASSWORD` in `certs/dev-secrets.env`.
- **Traces (OpenTelemetry → Tempo):** one order through the gateway is one trace: gateway → execution → position (risk check) → matching engine call, plus the strategy runner's calls. A latency point on the dashboard opens its trace.
- **Logs (Loki via Grafana Alloy):** apps write JSON log lines with `traceId` to `logs/json/`; the engine's and market-data's logs are collected too. A log line opens its trace, and a trace opens its log lines.
- **Alerts (Prometheus rules → Alertmanager :9093):** service down, breaker stuck open, 5xx errors, kill switch tripped, high reject rate, stale market price, slow engine.
- **Safe by default:** the gateway's metrics are on a separate admin port (9080), never on the public HTTPS port; Grafana has no default password.
- **Check it:** `tools/verify-all.sh --skip-build --observability` (about 2 minutes; it briefly stops position-service to prove the alert fires).

**Phase 11 — Chaos and load testing.** Phase 9 stops whole services; Phase 11 adds the half-broken failures (slow, lossy, cut links) and checks that money and trade records stay correct under load:
- **Network faults (Toxiproxy):** `tools/stack.sh chaos on` routes execution, position and the gateway through Toxiproxy to the engine, both databases, Redis and each other. `tools/chaos.sh fault NAME` injects one of 18 faults (engine slower than its deadline, position check timing out, database cut or reset mid-query, Redis slower than its timeout, fragmented gRPC frames, ...); `tools/chaos.sh clear` removes them.
- **Load with SLOs (k6, pinned Docker image):** `tools/chaos.sh load smoke|load` trades through the HTTPS gateway (matching pairs, resting orders and cancels, reads) and fails if p95 order latency is over 300 ms, any 5xx appears, or more than 1% of orders are rejected.
- **Random chaos run:** `tools/chaos.sh run --minutes 5 --seed 42` injects random faults while k6 trades. During each fault a probe order must get the correct answer fast (fail fast or fail closed, never a 500, never a hang); after it, orders must be accepted again on their own. The seed makes a run repeatable.
- **Safety checks:** `tools/chaos.sh check` proves nothing was lost or doubled: order totals match their trade records, quantities and status agree, no order stays UNKNOWN, every trade record reached positions exactly once, positions match their trade records, and resting orders in the database match the engine's book level by level.
- **Report:** each run writes `logs/chaos/<run>/report.md` (faults, probe answers, recovery times, SLO results, alerts that fired, safety checks); the faults show as orange annotations on the Grafana dashboard.
- **Found and fixed:** a cut or silent database gave 500s or held orders for 10-30 s (now: 3 s connection limit, 3-5 s query limit, clean 503 with `Retry-After`); a slow position-service made fail-closed take 6 s because of retries (now about 2 s); the gateway could not reach market-data at all (Eureka hostname); the gateway's HTTP client retried failed GETs after waiting out `Retry-After` and queued orders behind a 5-connection pool (now retries off and 100 connections per backend, found with Tempo traces).
- **Test hygiene:** runs cancel every resting test order afterwards and refuse to start while a kill switch is on; `tools/stack.sh reset-data --yes` wipes the dev trading data (prices are kept).
- **Check it:** `tools/verify-all.sh --skip-build --chaos` (10-12 minutes).

---

## Architecture (matching engine)

The matching engine is one C++ service with four stacked layers. An order flows down; fills flow back up:

```
Client (Execution Service, Java)
        │  gRPC
        ▼
┌───────────────────────────────────────────┐
│  C++ matching engine (services/matching-engine)
│  ┌─────────────────────────────────────┐  │
│  │ Layer 4 — gRPC server               │  │  thin adapter, passes work down
│  ├─────────────────────────────────────┤  │
│  │ Layer 3 — event log (write-ahead)   │  │  append to disk, replay on start
│  ├─────────────────────────────────────┤  │
│  │ Layer 2 — matching logic            │  │  cross, fill, sweep, maker price
│  ├─────────────────────────────────────┤  │
│  │ Layer 1 — order book                │  │  price-time priority, O(1) cancel
│  └─────────────────────────────────────┘  │
└───────────────────────────────────────────┘
```

The in-memory order book is a fast view that can be rebuilt; the append-only event log on disk is the source of truth (event sourcing). There is no normal database on the matching hot path — this is a deliberate choice for speed. The services around it use real databases (PostgreSQL for orders/fills, TimescaleDB for market data).

---

## Repository layout

```
.
├── docs/
│   ├── LedgerBull.docx                          # complete project document (+ architecture diagram)
│   ├── LedgerBull-Development-Story-and-Issues.docx  # build story, bugs & fixes, FAQ
│   └── adr/                       # Architecture Decision Records
├── infra/                         # docker-compose, k8s manifests (later)
├── observability/                 # Prometheus, alert rules, Grafana dashboard, Loki, Tempo, Alloy [built]
├── chaos/                         # Toxiproxy links and k6 load script (Phase 11)        [built]
├── services/
│   ├── eureka-server/             # service discovery          [built]
│   ├── config-server/             # central config             [built]
│   ├── api-gateway/               # Spring Cloud Gateway        [built]
│   ├── market-data-service/       # live market data ingest     [built]
│   ├── matching-engine/           # C++ order book + matching   [built]
│   ├── execution-service/         # checks, saving,             [built]
│   │                              #   state machine, query/cancel
│   ├── position-service/          # positions, FIFO PnL, post-trade
│   │                              #   risk monitor, kill switch [built]
│   ├── risk-service/              # empty placeholder — risk logic actually
│   │                              #   lives in execution-service (pre-trade)
│   │                              #   and position-service (post-trade)
│   ├── strategy-signal-service/   # Phase 6-7 signals + runner, Python [built]
│   └── alert-service/             # alerts                     [planned]
├── frontend/                      # Next.js site: overview, docs, help [built]
├── .trivyignore                   # documented CVE suppressions
└── README.md
```

---

## Getting started

**You need:** Java 21, Maven, Docker, Docker Compose, Git. For the matching engine: CMake and a C++17 compiler, plus gRPC + protobuf (`brew install grpc protobuf`).

**1. Start the databases:**
```bash
cd infra && docker compose up -d
```

**2. Start the Spring Cloud services** (each in its own terminal):
```bash
cd services/eureka-server       && mvn spring-boot:run   # 8761
cd services/config-server       && mvn spring-boot:run   # 8888
cd services/api-gateway         && mvn spring-boot:run   # 8080
cd services/market-data-service && mvn spring-boot:run   # 8081
```

**3. Build and run the matching engine:**
```bash
cd services/matching-engine
cmake -S . -B build -DCMAKE_PREFIX_PATH="$(brew --prefix)"
cmake --build build
./build/matching_engine_server                            # 50051
```

**4. Run the execution service:**
```bash
cd services/execution-service && mvn spring-boot:run      # 8082
```

**5. Run the position service:**
```bash
cd services/position-service && mvn spring-boot:run       # 8083
```

**6. Try it:**
```bash
# Resting sell
curl -X POST http://localhost:8082/api/execution/orders -H "Content-Type: application/json" \
  -d '{"order_id":"1","symbol":"BTC-USD","side":"SELL","type":"LIMIT","price":105,"quantity":5}'
# Crossing buy — returns a fill; both orders become FILLED
curl -X POST http://localhost:8082/api/execution/orders -H "Content-Type: application/json" \
  -d '{"order_id":"2","symbol":"BTC-USD","side":"BUY","type":"LIMIT","price":105,"quantity":5}'
# Query the order and its fills
curl http://localhost:8082/api/execution/orders/2

# Pull fills into the position service, recompute, then view positions and PnL
curl -X POST http://localhost:8083/api/positions/ingest-fills
curl -X POST http://localhost:8083/api/positions/recompute
# net quantity, realized PnL (FIFO), and unrealized PnL (live price) for one symbol
curl http://localhost:8083/api/positions/BTC-USD
# or all symbols at once
curl http://localhost:8083/api/positions
```

---

## Design notes and honest scope

- **Real data, simulated execution.** Crypto uses live real-time data; equities (later) will use free delayed data as a simulation. No real trades are placed — that needs a broker license and is out of scope.
- **Left for later phases on purpose:** observability (Phase 10); backups (Phase 12). Dev certificates are self-signed by a local CA; a real deployment would use a real CA and a secret manager.
- **Known limits (free single-VM setup):** the matching engine is single-threaded for now; there is no true high-availability failover (that needs paid multi-node infra); exchange-grade microsecond latency is not a goal on shared free infra. These are clear, on-purpose trade-offs, not mistakes.
- **Single-instance assumption in risk state:** `execution-service`'s `PositionClient` position cache, `position-service`'s `PostTradeRiskMonitor` breach-dedup maps, and its `FillIngestionScheduler` poller all hold per-JVM in-memory state with no cross-instance sharing or leader election. Each is safe as a single instance (the normal deployment here) but would need a shared cache and/or leader election before running either service as more than one replica.