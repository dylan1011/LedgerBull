# LedgerBull — Developer Handoff Guide

**Audience:** a new software developer taking over or joining this codebase.  
**Last updated:** 2026-12-28  
**Current status:** Phases 0–5 complete and tested end to end. Phase 6 (AI/ML signals) built and unit-tested; full-stack check with `tools/verify-all.sh` pending.

This document is the practical handoff: what the system is, how data flows, where code lives, how to run it, how risk works, and what not to break. Deeper narrative / diagrams also live in `docs/LedgerBull.docx` and `docs/LedgerBull-Development-Story-and-Issues.docx`.

---

## 1. What this project is

**LedgerBull** is a **demo real-time trading and risk platform**. It:

1. Ingests **live crypto market prices** (Coinbase WebSocket).
2. Accepts **orders** through a Java execution service.
3. Enforces **pre-trade risk** before anything reaches the engine.
4. Matches orders in a **C++ matching engine** (price-time priority).
5. Persists **orders and fills**, then derives **positions and PnL**.
6. Runs **post-trade risk** (breach events + loss-limit kill switch).

It uses **real market data** and a **real matching engine**, but it does **not** place broker trades (no license / out of scope). Goal: show production-shaped engineering on free/local tooling.

### Honest scope limits

| In scope now | Deliberately later |
|--------------|--------------------|
| Live crypto feed, matching, orders, positions, risk | Real broker routing |
| Local Docker Compose + Maven/CMake | Full K8s production HA |
| Pre-trade + post-trade risk, kill switch | Phase 8 TLS/mTLS/auth/rate limits |
| Trivy + TruffleHog + lint CI | Phase 9 Resilience4j, Phase 10 full observability |

---

## 2. End-to-end flow (the path you must understand)

```
Coinbase wss://
       │
       ▼
┌─────────────────────┐     TimescaleDB (ticks)
│ market-data-service │──── Redis key: latest:price:{symbol}
│      :8081          │
└─────────────────────┘

Client / curl / frontend
       │  HTTP
       ▼
┌─────────────────────┐  pre-trade RiskEngine
│ execution-service   │  - size, notional, position, fat-finger
│      :8082          │  - kill-switch read (from position-service)
└─────────┬───────────┘
          │  gRPC :50051
          ▼
┌─────────────────────┐
│ matching-engine     │  C++ order book + WAL crash recovery
│      (C++)          │
└─────────┬───────────┘
          │ fills back via gRPC response
          ▼
┌─────────────────────┐  PostgreSQL :5433  orders + fills
│ execution-service   │  state machine NEW→…→FILLED/CANCELLED/REJECTED
└─────────┬───────────┘
          │ HTTP poll every ~5s (FillIngestionScheduler)
          ▼
┌─────────────────────┐  PostgreSQL :5434
│ position-service    │  ingest fills → recompute net/lots/PnL
│      :8083          │  PostTradeRiskMonitor → risk_events + kill switch
└─────────────────────┘
```

**Critical wiring fact:** `POST /api/positions/ingest-fills` persists new fills and, when `ingested > 0`, **chains to `recomputePositions()`**, which updates positions/PnL and runs the Phase 5E monitor. A scheduled poller does this automatically every `ledgerbull.position.ingest-poll-ms` (default 5000). Manual `/recompute` still works.

---

## 3. Services and ports

| Service | Port | Language | Role |
|---------|------|----------|------|
| Eureka | 8761 | Java | Service discovery |
| Config Server | 8888 | Java | Central config (skeleton) |
| API Gateway | 8080 | Java | Spring Cloud Gateway |
| Market Data | 8081 | Java | Live WS ingest → TimescaleDB + Redis |
| Execution | 8082 | Java | Validate, risk, persist, gRPC to engine |
| Matching Engine | 50051 | C++ | Order book + matching + WAL |
| Position | 8083 | Java | Positions, FIFO PnL, post-trade risk |
| TimescaleDB | 5432 | Postgres | Market ticks |
| Execution Postgres | 5433 | Postgres | Orders / fills |
| Position Postgres | 5434 | Postgres | Positions / lots / risk |
| Redis | 6379 | Redis | `latest:price:{symbol}`, `signal:latest:{symbol}` |
| Strategy-signal | 8084 | Python | Phase 6: features + ML model → BUY/SELL/HOLD signals |

**Placeholders (not implemented):** `risk-service/` (risk lives in execution + position), `alert-service/`, `position-pnl-service/` (superseded by `position-service/`), `ai-sidecar/`.

---

## 4. Repository layout

```
LedgerBull/
├── README.md                 # High-level overview + quick start
├── docs/
│   ├── PROJECT.md            # THIS FILE — developer handoff
│   ├── LedgerBull.docx       # Full design doc + architecture diagram
│   ├── LedgerBull-Development-Story-and-Issues.docx
│   └── adr/                  # Architecture Decision Records
├── infra/docker-compose.yml  # TimescaleDB, Redis, both Postgres DBs, optional MD container
├── services/
│   ├── matching-engine/      # C++17 + proto + CMake
│   ├── execution-service/    # Spring Boot + Flyway + RiskEngine
│   ├── position-service/     # Spring Boot + Flyway + PostTradeRiskMonitor + kill switch
│   ├── market-data-service/
│   ├── eureka-server/, config-server/, api-gateway/
│   └── risk-service/         # empty placeholder
├── frontend/                 # Next.js + TypeScript + Tailwind (scaffolded)
├── scripts/                  # stack-up, verify-phase*, QA, diagnose
├── .github/workflows/
│   ├── lint.yml              # cppcheck, SpotBugs, ESLint
│   └── security-scan.yml     # Trivy (image + fs) + TruffleHog
└── .trivyignore              # Documented base-image CVE suppressions ONLY
```

---

## 5. Money and quantity conventions (do not break)

- **All prices and money are integer ticks**, `PRICE_SCALE = 100` (e.g. human `105.00` → `10500` ticks).
- Quantities are `long` integers.
- **No floating-point math** on the matching / PnL hot path. Convert to decimals only at API boundaries (`PriceConverter` / `Money.toHuman`).
- Maker fills execute at the **resting (maker) price**.
- Redis latest prices are stored as **human decimal strings** (e.g. `"64649.34"`); readers convert to ticks when needed.

---

## 6. Phase map (what is done)

| Phase | Status | What it delivered |
|-------|--------|-------------------|
| 0 | Done | Monorepo, tooling, Spring Cloud skeletons |
| 1 | Done | Market data WS (`wss://`), TimescaleDB, Redis, reconnect/backoff |
| 2 | Done | C++ book + matching + WAL + gRPC; execution submits orders |
| 3 | Done | Order lifecycle, persistence, query/cancel, both-side fill updates |
| 4 | Done | Position service, FIFO realized PnL, unrealized from Redis, query APIs |
| 5 | Done | Pre-trade risk, post-trade monitor, loss-limit kill switch |
| 6 | Built (full-stack check pending) | Python strategy-signal-service: 1-min bars, features, logistic-regression model with walk-forward holdout, baseline fallback, fail-closed, Redis `signal:latest:*` |
| 7–12 | Planned | Full pipeline (signals → orders), security, resilience, observability, chaos, deploy |

---

## 7. Matching engine (C++)

Path: `services/matching-engine/`

Four layers (top → bottom):

1. **gRPC server** — thin adapter (`ledgerbull.api.MatchingEngine`)
2. **Event log (WAL)** — append-only; replay rebuilds the book after crash
3. **Matching** — limit/market, partial fills, multi-level sweeps, maker price
4. **Order book** — price-time priority, FIFO per level, O(1) cancel index

Proto: `services/matching-engine/proto/matching_engine.proto` (also compiled into execution-service via Maven protobuf plugin).

Build:

```bash
cd services/matching-engine
cmake -S . -B build -DCMAKE_PREFIX_PATH="$(brew --prefix)"
cmake --build build
./build/matching_engine_server   # :50051
```

---

## 8. Execution service (Java)

Path: `services/execution-service/`  
DB: Postgres `:5433` / `ledgerbull_execution`  
Flyway: `V1` orders, `V2` fills

### Order path (must preserve)

1. Validate request (`OrderValidationService`)
2. **Save order as NEW** (before engine)
3. **`RiskEngine.evaluateNewOrder(...)`** — reject → mark REJECTED, **do not** call engine
4. gRPC `MatchingEngineClient.submitOrder`
5. On accept: persist fills + update order/maker state  
   On engine reject / unreachable: mark REJECTED

### HTTP API (`/api/execution`)

| Method | Path | Purpose |
|--------|------|---------|
| POST | `/orders` | Submit order |
| GET | `/orders/{orderId}` | Order + fills |
| GET | `/orders?symbol=&status=` | Filtered page |
| POST | `/orders/{orderId}/cancel` | Cancel if NEW / PARTIALLY_FILLED |
| GET | `/book/{symbol}` | Book query via engine |

### Order states

`NEW` → `PARTIALLY_FILLED` → `FILLED`, plus `CANCELLED`, `REJECTED`. Transitions are guarded (`OrderStatusTransitions`).

### Pre-trade risk (`RiskEngine`) — fail-closed

Order of checks (first reject wins):

1. **Order size** — `quantity > max-order-quantity`
2. **Notional** — human `price × qty` vs `max-notional-usd` (MARKET uses Redis mid)
3. **Kill switch + position limit** — one call to position-service via `PositionClient`  
   - If `risk_status=KILLED` → reject `"symbol X halted: loss limit breached"`  
   - Else project full fill vs `max-net-position-per-symbol`
4. **Fat-finger** — LIMIT only; `|order−market|/market×100 > fat-finger-band-percent`

`PositionClient`: RestClient, connect/read timeouts from config, retries with backoff, ~1s cache. Never invents net=0 on failure.

Default risk config (`application.yml` → `ledgerbull.risk`):

```yaml
max-order-quantity: 1000
max-net-position-per-symbol: 10000
max-notional-usd: 100000000      # raised so size/position can fire at ~$63k BTC
fat-finger-band-percent: 10
max-realized-loss-usd: 50000
fail-closed: true
position-service-base-url: http://localhost:8083
position-service-connect-timeout-ms: 500
position-service-read-timeout-ms: 2000
```

---

## 9. Position service (Java)

Path: `services/position-service/`  
DB: Postgres `:5434` / `ledgerbull_position`

### Flyway migrations

| Version | Purpose |
|---------|---------|
| V1 | `positions` (net_quantity, realized_pnl) |
| V2 | `lots` (FIFO open lots) |
| V3–V5 | `processed_fills` + taker_side + fill_created_at |
| V6 | `risk_events` (durable breach audit) |
| V7 | `symbol_risk_status` (ACTIVE / KILLED kill switch) |

### Fill → position pipeline

1. `FillIngestionScheduler` polls every 5s → `FillIngestionService.ingestFills()`
2. Fetch fills from execution; write new rows to `processed_fills` (idempotent by `source_fill_id`)
3. If `ingested > 0` → `PositionService.recomputePositions()`
4. Recompute replays **all** fills chronologically: rebuild lots, net, realized PnL
5. `PostTradeRiskMonitor.evaluateAfterFill(symbol, net, realizedPnl)` after each symbol save

### PnL rules

- **Net position:** signed; BUY adds, SELL subtracts (taker side).
- **Realized:** FIFO lots; sell consumes oldest lots; `(sell−lot)×qty` in ticks.
- **Unrealized:** read-time only from Redis latest price; **never store**; missing price → `null` (not 0).
- Long-only: oversell leftover is logged/skipped for PnL (no short lots).

### HTTP API (`/api/positions`)

| Method | Path | Purpose |
|--------|------|---------|
| POST | `/ingest-fills` | Pull fills (+ recompute if new) |
| POST | `/recompute` | Full replay recompute |
| GET | `/` | All positions (+ risk_status) |
| GET | `/{symbol}` | One position (+ risk_status / risk_reason) |
| GET | `/{symbol}/lots` | Open lots |
| GET | `/processed-fills` | Ingested fills |
| POST | `/{symbol}/risk/reset` | Manual kill-switch clear; body `{"confirm":true}`; header `X-Risk-Admin-Token` when `RISK_ADMIN_TOKEN` is set; idempotent (no-op if already ACTIVE) |

### Post-trade risk (5E) + kill switch (5F)

- **POSITION_BREACH** if `abs(net) > maxNetPositionPerSymbol`
- **LOSS_BREACH** if realized PnL `< -maxRealizedLossUsd` (in ticks)
- Events are **idempotent** (transition into breach / material worsen only — no spam per fill)
- On loss breach → **trip** `symbol_risk_status` to `KILLED` (idempotent)
- Kill clears **only** via manual reset (+ `KILL_RESET` audit event). **No auto-reset** when PnL recovers.

---

## 10. Market data service

- WebSocket: `wss://ws-feed.exchange.coinbase.com` (TLS; do not disable verification)
- Writes ticks to TimescaleDB; caches `latest:price:{symbol}` in Redis
- Hardened: reconnect with backoff, Redis-down fallback to DB, batch inserts

---

## 10a. Strategy-signal service (Phase 6, Python)

Path: `services/strategy-signal-service/` — FastAPI on **8084**. Signals are **information only**: this service never calls execution-service or places orders (that is Phase 7).

```
market-data-service :8081  --GET /api/market-data/history/{symbol}?minutes=1440-->  strategy-signal-service :8084
                                                                                     | 1-min bars -> features -> model
                                                                                     +--> Redis signal:latest:{symbol} (TTL 120 s)
                                                                                     +--> GET /api/signals/... (also via gateway :8080)
```

- **Data ownership:** reads market data **only through the market-data API**, never TimescaleDB directly.
- **Bars:** irregular ticks → 1-minute bars (last price per minute). Gaps up to 2 minutes are forward-filled; a longer gap restarts the series so features never span an outage.
- **Features (no look-ahead, tested):** 1-bar and 5-bar log returns, EMA(8)–EMA(21) gap / price, RSI(14) (Wilder), 30-bar volatility, z-score of the last return.
- **Model:** scikit-learn `StandardScaler + LogisticRegression` predicting "price higher in 5 bars". Walk-forward split (first 80% train, last 20% holdout), retrained every 15 min. It is used **only if** holdout accuracy ≥ max(training-majority baseline, 50%) + 2 points; otherwise the rule-based baseline is used and the response says `model_used: "baseline"`. Every response carries `model_version`, `trained_at`, holdout and baseline accuracy.
- **Signal:** `prob_up ≥ 0.60` → BUY, `≤ 0.40` → SELL, else HOLD. `confidence = |prob_up − 0.5| × 2`. `anomaly = |z| > 3`.
- **Fail-closed:** market data unreachable, fewer than 60 bars, or newest tick older than 120 s → `status: "UNAVAILABLE"` with a `reason`. Never a made-up HOLD. HTTP client: 2 s timeout, 2 retries with backoff. Redis down → keeps serving from memory, logs WARN.
- **API:** `GET /health`, `GET /api/signals`, `GET /api/signals/{symbol}`, `GET /api/signals/{symbol}/history?limit=1..500` (in-memory, newest first), `GET /api/signals/model`. Unknown symbol → 404 `{"error":"unknown_symbol"}`.
- **Config (env):** `MARKET_DATA_URL`, `REDIS_HOST`, `REDIS_PORT`, `SIGNAL_SYMBOLS` (default `BTC-USD,ETH-USD`), `SIGNAL_*` thresholds and intervals — see `app/config.py`.
- **Run:** `cd services/strategy-signal-service && python3 -m venv venv && . venv/bin/activate && pip install -r requirements.txt -r requirements-dev.txt && uvicorn app.main:app_factory --factory --port 8084`
- **Test:** `ruff check . && pytest -q` (41 tests). CI job `python-signal-service` in `lint.yml`.
- **Expect UNAVAILABLE for the first ~60 minutes** on a fresh TimescaleDB: the model needs 60+ one-minute bars (1440 is best). That is correct behaviour, not a bug.
- **Known limit:** signal history is in memory only (lost on restart); durable history is Phase 7.

---

## 11. Frontend

Path: `frontend/` — Next.js + TypeScript + Tailwind scaffold.  
Security bumps matter for CI Trivy fs: keep `next`, `sharp`, `nanoid` overrides current; preserve scoped `minimatch`/`brace-expansion` overrides (blanket overrides previously broke ESLint).

```bash
cd frontend && npm install && npm run build && npx eslint .
```

---

## 12. How to run locally

**Prereqs:** Java 21, Maven, Docker Desktop, CMake, C++17, gRPC/protobuf (`brew install grpc protobuf`), optionally `grpcurl`, `redis-cli`.

### Fast path (recommended)

```bash
# From repo root
cd infra && docker compose up -d && cd ..
./scripts/stack-up.sh          # DBs → engine → execution → position (+ recovery)
./scripts/stack-up.sh --status
./scripts/qa-full-suite.sh     # when stack is healthy
```

Useful: `--down`, `--why` (last log lines), `--tabs` (foreground commands).

### Manual path

1. `cd infra && docker compose up -d`
2. Eureka / Config / Gateway / Market-data (Maven) if needed
3. Build + run matching engine
4. `mvn spring-boot:run` (or jar) for execution then position

### Smoke test

```bash
# Resting sell + crossing buy
curl -X POST http://localhost:8082/api/execution/orders -H "Content-Type: application/json" \
  -d '{"order_id":"1","symbol":"BTC-USD","side":"SELL","type":"LIMIT","price":105,"quantity":5}'
curl -X POST http://localhost:8082/api/execution/orders -H "Content-Type: application/json" \
  -d '{"order_id":"2","symbol":"BTC-USD","side":"BUY","type":"LIMIT","price":105,"quantity":5}'

# Positions (auto-ingest within ~5s, or force)
curl -X POST http://localhost:8083/api/positions/ingest-fills
curl http://localhost:8083/api/positions/BTC-USD

# Kill-switch reset (only if tripped)
curl -X POST http://localhost:8083/api/positions/BTC-USD/risk/reset \
  -H "Content-Type: application/json" -d '{"confirm":true}'
```

**Order IDs must be numeric non-zero strings** (`"1"`, `"99"`). Non-numeric → validation error.

---

## 13. Scripts worth knowing

| Script | Purpose |
|--------|---------|
| `scripts/stack-up.sh` | Bring stack up with recovery / diagnosis |
| `scripts/qa-full-suite.sh` | Broader behavioral QA |
| `scripts/test-risk-checks-live.sh` | Live pre-trade risk behavioral tests |
| `scripts/verify-phase5f.sh` | **The QA gate** (v2): code existence, unit suites, live kill-switch E2E, security, scalability, DB invariants. Flags: `--static-only`, `--skip-build`, `--disruptive`, `--failover`, `--trip-live`. Set `RISK_ADMIN_TOKEN` to also verify the 401 path. |
| `scripts/verify-phase5[a-e]*.sh` | Earlier phase-gated checks |
| `scripts/diagnose-fill-flow.sh` | Debug fills → positions |
| `scripts/verify-trivy-fix.sh` | Local Trivy sanity |
| `scripts/guard-security-files.sh` | Guard against accidental security weakening |

Run verify/QA scripts from **project root**. They generally do **not** start services for you.

**Caveat:** `scripts/` and `data/` are listed in `.gitignore`, so none of these scripts are in git. They exist only on the original development machine; copy them out of band or remove the ignore rule before relying on them elsewhere.

---

## 14. CI / security (do not weaken)

### Workflows

- **Lint:** cppcheck (C++ fails on issues), SpotBugs, ESLint
- **Security Scan:** Trivy image (`market-data-service`, `--no-cache --pull`) + Trivy fs (repo) + TruffleHog  
  Severity gate: **HIGH,CRITICAL**, `exit-code: 1`. No `continue-on-error` on gates.

### Policy

- **Fix** real dependency CVEs with version bumps (Java BOM/`tomcat.version`, npm bumps/overrides).
- **Suppress** only unfixable **upstream base-image** (pebble / Temurin) CVEs in `.trivyignore`, each with a **dated comment**.
- OWASP Dependency-Check was **removed** (NVD flaky); Trivy covers dependency CVEs.

### Recent security pins (examples — check poms/package.json for current)

- Netty BOM ≥ `4.1.137.Final`
- Tomcat embed ≥ `10.1.59` (property `tomcat.version`)
- Frontend: Next ≥ `16.3.3`, sharp ≥ `0.35.4`, nanoid override `3.3.18`

---

## 15. Design decisions a new owner must respect

1. **Risk is in-process**, not a separate `risk-service`: pre-trade in execution, post-trade in position.
2. **Fail-closed** on missing position/price/kill-state when `fail-closed: true`.
3. **Save-before-engine** so orders are never silently lost.
4. **Event-sourced matching engine** (WAL is source of truth; memory is a rebuildable view).
5. **Separate DBs** for execution vs position (execution = what happened; position = what you hold).
6. **Integer money** everywhere internal.
7. **Single-instance in-memory state** today: PositionClient cache, PostTradeRiskMonitor dedup maps, ingest scheduler — safe as one replica; need shared cache/leader election before horizontal scale.
8. **Kill switch never auto-resets.**
9. Do **not** change matching/PnL math casually; prefer additive risk/API changes.

---

## 16. Common pitfalls

| Symptom | Likely cause |
|---------|--------------|
| Orders rejected `"position data unavailable"` | Position-service down, or PositionClient timeout (cold start) |
| Positions stale after fills | Ingest/scheduler not running; check position logs / poll interval |
| Fat-finger / notional unexpected | Live BTC ~$63k; use near-market prices; notional cap is $100M |
| `"order_id must be numeric"` | Use `"123"` not `"ord-1"` |
| Trivy red on docs-only push | Base-image pebble CVEs; check `.trivyignore` dated entries |
| ESLint crash after npm override | Scoped brace-expansion overrides for minimatch v3 vs v10 — keep them |
| Kill still blocking after PnL recover | Expected — call manual reset with `confirm:true` |
| Port / Flyway errors on start | `./scripts/stack-up.sh --why`; schema issues need code fix, not endless restart |

DB tip: position fills table column is `fill_quantity`, not `quantity`.

---

## 16a. Issue register (full QA pass, 2026-11-12)

Found by code review, unit tests, and live probes; verified again by `scripts/verify-phase5f.sh` v2 after the fixes.

### Fixed in this pass

| # | Issue | Fix | Verified by |
|---|-------|-----|-------------|
| 1 | Position-limit check rejected risk-reducing orders, so an over-limit book could never be unwound (live: net 12014 vs cap 10000, every SELL rejected). | `RiskEngine.reducesExposure()` exempts orders that strictly shrink exposure on the same side; sign flips still capped. | `RiskEngineTest` (17), gate C3 live |
| 2 | C++ engine had no locking under the multi-threaded gRPC sync server. | `engine_mutex_` held across Submit/Cancel/QueryBook in `matching_engine_service.cpp`. | gate C4 concurrency probe |
| 3 | WAL checksum used `std::hash` (not stable across toolchains). | FNV-1a 64 hex checksum; legacy `std::hash` lines still accepted on read. | 3 new C++ tests (vectors, legacy load, tamper reject) |
| 4 | Kill-switch reset endpoint unauthenticated. | Optional `X-Risk-Admin-Token` (constant-time compare) from `RISK_ADMIN_TOKEN`; startup WARN when unset. Full authn is still Phase 8. | gate C2 (401 path runs when token set) |
| 5 | Redis latest price never expired; dead feed left a stale quote in use for risk and PnL. | `marketdata.latest-ttl-seconds` (120) on `latest:price:*`; readers already fail closed on a missing key. | `redis-cli ttl` after rebuild |
| 6 | Monitor exceptions inside the recompute transaction became `UnexpectedRollbackException` at commit. | Evaluation runs in its own `REQUIRES_NEW` `TransactionTemplate`; failures logged, kill-state durable. | `PostTradeRiskMonitorTest` (10) |
| 7 | `resetKill` on a never-killed symbol fabricated a `KILL_RESET` audit row. | No-op (200, no write) unless status is KILLED. | `SymbolRiskStatusServiceTest` (6), gate C2 idempotency |
| 8 | position-service JUnit context could not load (repositories unmocked). | Test config mocks all repositories and a `PlatformTransactionManager`. | suite 3 → 28 tests |
| 9 | No unit coverage for FIFO PnL / chronological replay / oversell / kill-state surfacing. | `PositionServiceRecomputeTest` (9). | |
| 9a | A position already in breach at startup (or after a limit change) was never evaluated until the next fill, so no breach row / no kill trip (live: net 12014 > 10000 with zero `risk_events`). | `StartupRecompute` runs one idempotent full recompute on `ApplicationReadyEvent`. | live: POSITION_BREACH recorded on restart; `qa-full-suite.sh` §6 |
| 9b | Restart helpers used `lsof -ti:<port>`, which also matches *clients* of that port; restarting execution killed position-service (it polls 8082). | All port lookups in `stack-up.sh` / `verify-phase5f.sh` are `-sTCP:LISTEN` scoped. | |

### Still open (documented, not blocking Phase 5)

| # | Issue | Where | Severity | Target |
|---|-------|-------|----------|--------|
| 10 | Fill ingestion is N+1 HTTP (list orders, then GET each) every poll; unbounded by order history. Needs a bulk `GET /api/execution/fills?since=` endpoint. | `ExecutionClient.fetchAllFills` | Medium | Phase 7 |
| 11 | Fill idempotency key is a composite, not execution's fill `id`; two identical fills collapse. | `FillIdempotencyKey` | Low | Phase 7 |
| 12 | Lots are long-only; net can go negative but covering a short opens a new long lot instead of realising PnL. | `PositionService.consumeLotsFifo` | Low | Phase 7 |
| 13 | gRPC execution→engine is plaintext; engine server has no TLS. | `GrpcClientConfig`, `server_main.cpp` | Medium | Phase 8 |
| 14 | Risk limits duplicated in two `application.yml` files; config-server is empty and unused. | execution + position config | Low | Phase 8/12 |
| 15 | Single-instance in-memory state (PositionClient cache, monitor dedup maps, ingest poller) blocks horizontal scaling. | documented inline | Medium | Phase 9 |
| 16 | `docker-compose.yml` containerises only market-data-service; api-gateway has no actuator. | `infra/`, `api-gateway/` | Low | Phase 12 |
| 17 | `scripts/` and `data/` are gitignored, so the QA scripts are not version-controlled. | `.gitignore` | Low | now (decision needed) |

---

## 17. Suggested first week for a new developer

1. Read this file + `README.md` + ADR-001.
2. Bring stack up with `./scripts/stack-up.sh`; run a crossing order; watch position update within ~5s.
3. Trace one order in code: `ExecutionController` → `ExecutionService` → `RiskEngine` → `MatchingEngineClient` → C++ server.
4. Trace fills: execution fills table → ingest → recompute → `PostTradeRiskMonitor`.
5. Run `scripts/test-risk-checks-live.sh` and `scripts/qa-full-suite.sh`.
6. Skim CI workflows and `.trivyignore` policy before changing deps.
7. Only then pick a Phase 6+ feature (AI signals) or Phase 8 security hardening.

---

## 18. Where to look next

| Need | Location |
|------|----------|
| Product / architecture narrative | `docs/LedgerBull.docx` |
| Bugs faced & FAQ | `docs/LedgerBull-Development-Story-and-Issues.docx` |
| Tech stack rationale | `docs/adr/ADR-001-tech-stack.md` |
| Engine API | `services/matching-engine/proto/matching_engine.proto` |
| Pre-trade risk | `.../execution/.../risk/RiskEngine.java` |
| Post-trade + kill | `.../position/.../risk/PostTradeRiskMonitor.java`, `SymbolRiskStatusService.java` |
| Local orchestration | `scripts/stack-up.sh`, `infra/docker-compose.yml` |

---

*Handoff principle: preserve the end-to-end path (market → risk → match → persist → position → post-trade). Prefer small additive changes; treat matching, PnL math, and security gates as high-care areas.*
