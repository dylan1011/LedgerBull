# LedgerBull — Developer Handoff Guide

**Audience:** a new software developer taking over or joining this codebase.  
**Last updated:** 2026-12-28  
**Current status:** Phases 0–6 complete and tested end to end (`tools/verify-all.sh`: all unit suites and live checks pass; signals fail closed when market data stops).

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
| Trivy + TruffleHog + lint CI, Resilience4j breakers | Phase 10 full observability |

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
| API Gateway | 8080 (HTTPS) | Java | Spring Cloud Gateway MVC: JWT check, roles, Redis rate limits, identity headers |
| Market Data | 8081 | Java | Live WS ingest → TimescaleDB + Redis |
| Execution | 8082 | Java | Validate, risk, persist, gRPC to engine |
| Matching Engine | 50051 (mTLS) | C++ | Order book + matching + WAL |
| Position | 8083 | Java | Positions, FIFO PnL, post-trade risk |
| Auth | 8085 | Java | Phase 8: users (BCrypt), sign-in, JWT issue. DB `ledgerbull_auth` on the 5433 server |
| TimescaleDB | 5432 | Postgres | Market ticks |
| Execution Postgres | 5433 | Postgres | Orders / fills |
| Position Postgres | 5434 | Postgres | Positions / lots / risk |
| Redis | 6379 | Redis | `latest:price:{symbol}`, `signal:latest:{symbol}` |
| Strategy-signal | 8084 | Python | Phase 6: features + ML model → BUY/SELL/HOLD signals. Phase 7: strategy runner (off by default) |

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
| 6 | Done | Python strategy-signal-service: 1-min bars, features, logistic-regression model with walk-forward holdout, baseline fallback, fail-closed, Redis `signal:latest:*` |
| 7 | Done | Strategy runner (signal → order through execution + risk), durable signal/decision history, `source` tag, bulk fills read, fill-id keys, short lots |
| 8 | Done | Security: auth-service (BCrypt + JWT), gateway JWT + roles + HTTPS, engine mTLS, Redis rate limits, internal service token |
| 9 | Done | Reliability: breakers, deadlines, fail-closed, UNKNOWN-order settling, supervised engine, graceful shutdown, health probes, failure drills |
| 10 | Done | Observability: Prometheus metrics, Grafana dashboard, OpenTelemetry traces in Tempo, JSON logs in Loki, alerts in Alertmanager |
| 11 | Done | Chaos and load: Toxiproxy network faults, k6 SLOs, seeded random chaos runs, safety checks on money and trade records, database timeouts and 503s |
| 12 | Done | Deployment: a container image for every service, one-command container stack, CI image build + Trivy scan + GHCR publish; backups with a tested restore; daily loss limit; hosted website demo on Vercel |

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
2. Fetch fills from execution with the bulk read `GET /api/execution/fills?after_id=&limit=` (one call per page of 500, cursor = highest `execution_fill_id` minus a 500-id overlap for late commits); write new rows to `processed_fills`, keyed `fill:{execution fill id}`. Pre-Phase 7 rows (`composite:` key) are upgraded in place on the first poll, never counted twice
3. If `ingested > 0` → `PositionService.recomputePositions()`
4. Recompute replays **all** fills chronologically: rebuild lots, net, realized PnL
5. `PostTradeRiskMonitor.evaluateAfterFill(symbol, net, realizedPnl)` after each symbol save

### PnL rules

- **Net position:** signed; BUY adds, SELL subtracts (taker side).
- **Realized:** FIFO lots. A SELL closes the oldest long lots, `(sell−lot)×qty`; a BUY closes the oldest short lots, `(lot−buy)×qty`; in ticks.
- **Unrealized:** read-time only from Redis latest price; **never store**; missing price → `null` (not 0).
- **Short lots (Phase 7):** selling more than you hold opens a SELL lot for the rest; a later BUY covers it and realizes PnL; a bigger BUY flips to long. Unrealized on a short lot is `(lot−current)×qty`. Lots saved before Phase 7 have side BUY.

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

Path: `services/strategy-signal-service/` — FastAPI on **8084**. Scoring is information only and never places orders; the Phase 7 runner (§10b) is the only part that sends orders, and only from `app/clients/trading.py`.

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
- **API:** `GET /health`, `GET /api/signals`, `GET /api/signals/{symbol}`, `GET /api/signals/{symbol}/history?limit=1..500` (durable SQLite since Phase 7, newest first), `GET /api/signals/model`. Unknown symbol → 404 `{"error":"unknown_symbol"}`.
- **Config (env):** `MARKET_DATA_URL`, `REDIS_HOST`, `REDIS_PORT`, `SIGNAL_SYMBOLS` (default `BTC-USD,ETH-USD`), `SIGNAL_*` thresholds and intervals — see `app/config.py`.
- **Run:** `cd services/strategy-signal-service && python3 -m venv venv && . venv/bin/activate && pip install -r requirements.txt -r requirements-dev.txt && uvicorn app.main:app_factory --factory --port 8084`
- **Test:** `ruff check . && pytest -q` (75 tests with Phase 7). CI job `python-signal-service` in `lint.yml`.
- **Expect UNAVAILABLE for the first ~60 minutes** on a fresh TimescaleDB: the model needs 60+ one-minute bars (1440 is best). That is correct behaviour, not a bug.
- **History:** every signal is saved to SQLite (`SIGNAL_DB_PATH`, default `data/ledgerbull-signals.db`, gitignored), kept `SIGNAL_RETENTION_DAYS` (30).

---

## 10b. Strategy runner (Phase 7, full pipeline)

```
market-data --> signal (Phase 6) --> runner: plan() --> POST /api/execution/orders (MARKET, source=STRATEGY)
                                       ^                     |  pre-trade RiskEngine + kill switch decide last
                                       |                     v
                 GET /api/positions/{symbol} <-- position-service <-- bulk fills read <-- fills
```

- **Off by default:** `STRATEGY_ENABLED=false`. Off means the timer never trades, `run-once` is a dry run, and `run-once?dry_run=false` returns 409.
- **Long-only by default:** `STRATEGY_ALLOW_SHORT=false` → SELL only sells what is held (never below 0). `true` → may go short down to `-STRATEGY_MAX_POSITION`.
- **Rules (`app/strategy.py` `plan()`, pure, unit-tested), in order:** signal not OK → HOLD; anomaly → HOLD; HOLD signal → HOLD; confidence < `STRATEGY_MIN_CONFIDENCE` (0.3) → HOLD; position unreadable → SKIP (fail closed); symbol KILLED → SKIP; hourly cap `STRATEGY_MAX_ORDERS_PER_HOUR` (6) → SKIP; cooldown `STRATEGY_COOLDOWN_SECONDS` (300) → SKIP; size `STRATEGY_ORDER_QUANTITY` (1) capped so net stays within `±STRATEGY_MAX_POSITION` (5) → ORDER.
- **Order path:** always through execution-service REST, MARKET, `source: "STRATEGY"`. Order id = epoch ms × 1000 + counter (numeric, unique across restarts). A timeout retry reuses the same id, so execution's duplicate check makes it safe.
- **Every decision is saved** (SQLite `decisions` table) with reason, signal, confidence, net before, order id and result (ACCEPTED / REJECTED with execution's reason / ERROR). Cooldown and the hourly cap read this table, so they survive restarts.
- **Runs** right after each scoring pass (every `SIGNAL_SCORE_INTERVAL_SECONDS`) when enabled. `STRATEGY_AUTO_RUN=false` keeps it to manual `run-once` only.
- **API (also via gateway `/api/strategy/**`):** `GET /api/strategy/status`, `GET /api/strategy/decisions?symbol=&limit=1..500`, `POST /api/strategy/run-once?dry_run=`. `signal_override=BUY|SELL|HOLD` works only with `STRATEGY_TEST_HOOKS=true` (used by `tools/verify-all.sh --pipeline`), else 403.
- **Turn it on:** `STRATEGY_ENABLED=true tools/stack.sh restart-signal` (add `STRATEGY_ALLOW_SHORT=true` for shorts). Paper trading only: orders match on our own engine.
- **Execution changes:** `orders.source` column (V3, default MANUAL, `source` must be MANUAL or STRATEGY → else 400); `GET /api/execution/fills?after_id=0&limit=1..1000` returns `{fills:[{id, taker_order_id, maker_order_id, symbol, price, quantity, taker_side, created_at}], next_after_id, has_more}`.
- **Position changes:** `processed_fills.execution_fill_id` (V8, unique); bulk ingestion; short lots (see PnL rules above).
- **Known limits:** runner is single-instance (one process owns the SQLite file); the engine is still single-symbol (BTC-USD), so `STRATEGY_SYMBOLS` defaults to BTC-USD; a MARKET order with no resting liquidity fills 0 and is recorded as ACCEPTED with `filled 0`.

---

## 10c. Security (Phase 8)

```
client --HTTPS + JWT--> api-gateway :8080 --(X-Internal-Token, X-Auth-User, X-Auth-Roles)--> execution / position / signal / auth
                         | 401 bad/missing JWT, 403 wrong role, 429 rate limit          execution --mTLS--> engine :50051
```

- **Certs and secrets:** `tools/gen-dev-certs.sh` (run by `tools/stack.sh up`) creates `certs/`: a dev CA (EC P-256, 825 days), `engine.crt` (server), `execution-client.crt` (client), `gateway.p12` (HTTPS), and `dev-secrets.env` with random `JWT_SECRET`, `INTERNAL_SERVICE_TOKEN`, `GATEWAY_KEYSTORE_PASSWORD`, `LEDGERBULL_ADMIN_PASSWORD`, `RISK_ADMIN_TOKEN`. `certs/` and `*.p12` are gitignored; verify S13/S14 check nothing is tracked.
- **auth-service (8085):** `POST /api/auth/register` (TRADER only; `AUTH_ALLOW_REGISTRATION=false` closes it), `POST /api/auth/login` → `{access_token, token_type, expires_in, username, role}`, `GET /api/auth/me` (from gateway headers). Username 3-32 `[a-z0-9_.-]`, password 12-128 chars, BCrypt cost 12. Wrong password and unknown user return the same 401 message, and an unknown user still runs one BCrypt compare. Admin is created or reset at startup from `LEDGERBULL_ADMIN_USERNAME` / `LEDGERBULL_ADMIN_PASSWORD`. Flyway `V1__create_users_table.sql`.
- **JWT:** HS256, `iss=ledgerbull-auth`, `sub=username`, `roles=[TRADER|ADMIN]`, `exp` = 60 min (`JWT_TTL_MINUTES`), `jti`. Secret must be ≥ 32 bytes; auth-service and gateway refuse to start otherwise.
- **Gateway rules (`SecurityConfig`):** login/register open; ADMIN for `POST /api/positions/*/risk/reset`, `POST /api/positions/ingest-fills|recompute`, `POST /api/strategy/run-once`; everything else needs any valid token. Stateless, no sessions. Clearing a kill switch still also needs `X-Risk-Admin-Token` at position-service.
- **Identity headers (`IdentityHeadersFilter`):** strips client-sent `X-Internal-Token`, `X-Auth-User`, `X-Auth-Roles`, `Authorization`; adds the internal token and the signed-in user and roles.
- **Rate limits (`RateLimitFilter`):** Redis fixed 1-minute windows, key `ratelimit:{bucket}:{user|ip}:{minute}`. Buckets: `orders` (POST /api/execution/orders, 30), `api` (300), `auth` (per IP, 10). 429 + `Retry-After`. Redis down → requests pass with a WARN (pre-trade risk still guards orders). `RATE_LIMIT_*` env vars.
- **Internal token:** execution, position, auth (`InternalTokenFilter`) and signal (middleware) reject `/api/**` without `X-Internal-Token` (constant-time compare); `/actuator/**` and `/health` stay open. Execution→position, position→execution and the strategy runner send it. Empty token = check off (unit tests only; WARN at startup).
- **Engine mTLS:** engine reads `LEDGERBULL_ENGINE_TLS_CERT/KEY/CA` and requires a client cert signed by the CA (all three or none; none = plaintext with a loud log line). Execution: `ENGINE_TLS_ENABLED=true` + `ENGINE_TLS_CLIENT_CERT/KEY` (PKCS#8 PEM) + `ENGINE_TLS_CA`, via gRPC `TlsChannelCredentials`. `tools/stack.sh` turns both on. `tools/tls-probe.py` checks the engine refuses a client without a cert.
- **Sign in by hand:** `source certs/dev-secrets.env; curl --cacert certs/ca.crt -XPOST https://localhost:8080/api/auth/login -H 'Content-Type: application/json' -d "{\"username\":\"admin\",\"password\":\"$LEDGERBULL_ADMIN_PASSWORD\"}"`.
- **Known limits:** one shared HS256 secret (not per-service keys or JWKS); no refresh tokens or token revocation (tokens expire in 60 min); market-data-service (read-only public prices, in Docker) does not check the internal token yet; internal service-to-service HTTP is token-protected but not encrypted (single host); dev CA only.

---

## 10d. Reliability (Phase 9)

| Call | Timeout / deadline | Breaker (name) | When it is open |
|------|--------------------|----------------|-----------------|
| execution → engine (gRPC) | 2 s deadline per call (`ENGINE_DEADLINE_MS`) | `matchingEngine`: window 10, min 5, ≥50% fail, open 10 s, 2 trial calls | 503 at once ("circuit open"); order REJECTED |
| execution → position | connect 500 ms, read per config, 2 retries | `positionService` (same rules) | "position data unavailable (fail-closed)" at once |
| position → execution (fill poll) | RestClient timeouts | `executionService`: window 6, min 3, open 15 s, 1 trial | poll skipped; positions still served |
| gateway → each backend | connect 2 s, read 15 s | one per backend (`BackendGuardFilter`), open 10 s | 503 JSON `{"error":"service_unavailable","service":...}` + `Retry-After` |
| signal → market-data / position / execution | httpx timeouts, retries with jittered backoff | consecutive-failure breaker (`app/resilience.py`), 5 fails, open 10 s | signal UNAVAILABLE / runner SKIP / order ERROR, no call made |
| any → Redis | 500 ms command + connect timeout | none (fast timeout) | risk: "market price unavailable (fail-closed)"; gateway rate limit lets requests through |

- **What counts as a failure:** only "the other side is not answering" (connection refused, timeout, gRPC UNAVAILABLE/DEADLINE_EXCEEDED, 502/504). A normal answer (reject, 400, 404, a backend's own 503) does not open a breaker.
- **No blind retries on submit:** a retry after a timeout could place an order twice. Safe retries reuse the same `order_id` (execution returns 409 for a duplicate, the strategy runner treats that as "already placed").
- **UNKNOWN orders:** a submit that hits the deadline is marked `UNKNOWN`, the API answers 504. `UnknownOrderResolver` (every 10 s, `UNKNOWN_ORDER_CHECK_MS`) asks the engine to cancel that id when it answers: cancelled → `CANCELLED` (it was resting), not found → `REJECTED`. Known limit: if it fully traded during the timeout, those trade records were not saved.
- **Faster recovery:** when `matchingEngine` goes HALF_OPEN, the gRPC channel's reconnect backoff is reset, so the trial call reconnects at once.
- **Engine:** `tools/supervise.sh` restarts it on exit (1, 2, 4 ... 10 s backoff; restart count in `logs/engine.restarts`). SIGTERM/SIGINT → stop accepting, drain up to 3 s, exit; the event log was flushed before every book change, so replay gives the same book.
- **Health:** `/actuator/health` (details on) shows `matchingEngine`, `positionService` (execution) and `executionService` (position): CLOSED = UP, HALF_OPEN = UNKNOWN, OPEN = DOWN. Probes: `/actuator/health/liveness`, `/actuator/health/readiness`. Gateway: `GET /api/gateway/circuits` (signed in). Signal: `/health` → `circuits`.
- **Drills:** `tools/stack.sh stop NAME | start NAME | crash-engine`, and `tools/verify-all.sh --resilience` (R1-R11): probes, duplicate ids, UNKNOWN settling, engine crash + replay, engine outage (fail fast, REJECTED, recovery), position outage (fail closed), execution outage (positions keep serving), Redis outage, auth outage (JWTs keep working), signal outage (gateway breaker), strategy runner with execution down.
- **Known limits:** breakers are per process (not shared across replicas); no automatic failover to a second engine (single VM); market-data-service (Docker) has no breaker of its own.

---

## 10e. Observability (Phase 10)

| Signal | Where it comes from | Where it goes | Look at it |
|--------|---------------------|---------------|------------|
| Metrics | Micrometer `/actuator/prometheus` (execution, position, auth, market-data; gateway on admin port 9080), `prometheus_client` `/metrics` (signal) | Prometheus, scrape every 5 s, kept 3 days | Grafana *LedgerBull overview* (http://localhost:3001), Prometheus :9090 |
| Traces | Micrometer Tracing + OpenTelemetry bridge (Java), OpenTelemetry SDK (Python), W3C `traceparent` | OTLP/HTTP :4318 → Tempo, kept 24 h | Grafana Explore → Tempo; service graph from Tempo's metrics generator |
| Logs | Spring Boot ECS JSON to `logs/json/<name>.json` (`LOG_JSON_FILE`), Python JSON lines, engine text log, market-data container stdout | Grafana Alloy → Loki, kept 3 days; labels `app`, `service`, `level`; `trace_id` as structured metadata | Grafana Explore → Loki: `{app="ledgerbull"} \| trace_id="<id>"` |
| Alerts | `observability/prometheus/alerts.yml` | Alertmanager :9093 (local only, no outside receiver yet) | Alertmanager UI, red annotations on the dashboard |

**Our own metrics** (Prometheus names):

| Metric | Labels | Meaning |
|--------|--------|---------|
| `ledgerbull_orders_total` | `result` (accepted, rejected, unknown), `reason` (size_limit, notional_limit, position_limit, kill_switch, position_unavailable, price_unavailable, circuit_open, engine_unavailable, other), `source` | Every order outcome. Reasons are grouped so the label stays small; the full text is in the log line. |
| `ledgerbull_engine_call_seconds` | `method` (SubmitOrder, CancelOrder, QueryBook), `error` | Histogram of gRPC calls to the engine, also a span in the trace. |
| `ledgerbull_breaker_state` | `application`, `name` | 0 CLOSED, 1 OPEN, 2 HALF_OPEN (Java and Python). Plus `ledgerbull_breaker_calls_total{kind="not_permitted"}`, `ledgerbull_breaker_failure_rate`. |
| `ledgerbull_kill_switch_trips_total`, `_resets_total` | `symbol` | Kill switch changes. `ledgerbull_risk_symbols_killed` = halted now (read from the DB at scrape time, -1 if unreachable). |
| `ledgerbull_risk_events_total` | `type`, `symbol` | Post-trade risk events (LOSS_BREACH, POSITION_BREACH). |
| `ledgerbull_gateway_rate_limited_total` | `bucket` (orders, api, auth) | 429 answers. `ledgerbull_gateway_rate_limit_skipped_total` = Redis down, limit not applied. |
| `ledgerbull_marketdata_last_tick_age_seconds` | `symbol` | Seconds since the last price tick (-1 before the first). `ledgerbull_marketdata_ticks_total` counts ticks. |
| `ledgerbull_signals_total`, `ledgerbull_strategy_decisions_total` | `symbol`, `result` / `decision`, `order_result` | Signal service output and the runner's choices. |

**Alert rules:** `ServiceDown` (scrape fails 30 s), `CircuitBreakerOpen` (20 s), `Http5xxErrors` (> 0.2/s for 2 min), `KillSwitchTripped` (any trip in 5 min), `HighOrderRejectRate` (> 50% with real volume, 2 min), `StaleMarketPrice` (no tick 30 s, for 1 min), `EngineSlow` (p95 > 250 ms for 5 min).

- **One request, one trace:** the gateway replaces any incoming `traceparent` with its own span before proxying (`TraceHeaderFilter`), Boot's `RestClient.Builder` carries it from execution to position and from position to execution, and the engine call is an Observation, so it is a child span with a timer. The signal service continues the trace and passes it on through `TracingTransport`. The C++ engine itself is not instrumented (its call is timed and traced from execution).
- **Exemplars:** latency histograms carry the trace id of sample requests (Prometheus `exemplar-storage`), so a slow point on the dashboard opens its trace.
- **Sampling:** 100% in dev (`TRACING_SAMPLE_PROBABILITY`, default 1.0). The fill poller and scheduled jobs make a few traces per second; Tempo keeps 24 h.
- **Security:** gateway actuator only on 9080 (plain HTTP, not public); backends' actuator was already outside `/api/**` (Phase 8). Grafana admin password from `certs/dev-secrets.env`, sign-up off. Prometheus, Loki, Tempo and Alertmanager have no auth: they are for a local or private network only.
- **Checks:** `tools/verify-all.sh --observability` (O1-O10): targets up, our metrics exist, Grafana data sources healthy, dashboard provisioned, one gateway order is one trace with gateway, execution, position and the engine call, a log line in Loki carries the order's trace id, alert rules loaded, ServiceDown fires and reaches Alertmanager when position-service is stopped, gateway metrics not on the public port. Static: S21-S25 (dependencies, pinned images, `promtool check config`, dashboard JSON, admin port).
- **Known limits:** single Prometheus/Loki/Tempo on local disk (no HA, no long-term storage); no alert receivers outside the stack yet; the engine has no metrics endpoint of its own; Tempo and Loki run as root in dev to write their volumes.

## 10f. Chaos and load testing (Phase 11)

Phase 9 proved each service survives being stopped or crashed. Phase 11 tests the failures that are harder to see: links that are slow, lossy, fragmented or cut while traffic flows, and it checks the result in the databases and the engine, not only in HTTP answers.

**Pieces**

| Piece | Where | What it does |
|-------|-------|--------------|
| Toxiproxy 2.13 | `chaos/docker-compose.yml`, `chaos/toxiproxy.json` | Six TCP links: execution → engine (gRPC, mTLS passes through), execution → its Postgres, position → its Postgres, apps → Redis, position → execution API (trade record polling), execution → position API (pre-trade check). Runs with host networking (like the apps) and reaches upstreams on localhost; every proxy and the control API listen on 127.0.0.1 only. |
| Chaos mode | `tools/stack.sh chaos on/off` | Restarts execution, position and the gateway with their addresses pointed at Toxiproxy (marker `logs/chaos.mode`; `stack.sh down` ends it). Raises the per-user order rate limit so one load-test user can trade. |
| Chaos tool | `tools/chaos.sh` → `tools/chaos/chaos.py` (standard library only) | `status`, `faults`, `fault NAME`, `clear`, `probe`, `load`, `check`, `run`. Unit tests: `tools/chaos/test_chaos.py` (fake Toxiproxy and databases). |
| Load | `chaos/k6/trading.js`, `grafana/k6:1.8.0` | Trades through the HTTPS gateway with the dev CA (TLS verified). Mix: 40% matching BUY/SELL pairs at one anchor price, 40% resting orders 0.2-1% away then cancelled, 20% reads. All quantity 1 near one price, so profit and loss stays near zero and the loss-limit kill switch is not tripped. |

**Fault catalog** (`tools/chaos.sh faults`): for each fault the expected answer of a probe order and a time limit.

| Link | Faults | Expected |
|------|--------|----------|
| engine | `engine_slow` 300 ms, `engine_jitter` 0-450 ms, `engine_fragmented` (small TCP pieces) | accepted, < 2.5 s |
| engine | `engine_timeout` 2.6 s (> 2 s deadline) | 504 (outcome unknown) or 503 once the breaker opens; the UNKNOWN order is settled afterwards |
| engine | `engine_cut` | 503 in < 1.5 s (breaker) |
| position API | `position_slow` 400 ms / `position_timeout` 2.5 s (> 2 s read timeout) / `position_cut` | accepted / rejected fail-closed (400 or 503) |
| execution API | `execution_api_slow`, `execution_api_cut` | orders unaffected; positions catch up afterwards |
| execution DB | `execution_db_slow` / `execution_db_cut` / `execution_db_reset` (connections reset mid-query) | accepted / 503 in < 5 s / accepted or 503 |
| position DB | `position_db_slow` / `position_db_cut` | accepted / fail closed |
| Redis | `redis_slow` 200 ms / `redis_timeout` 900 ms (> 500 ms timeout) / `redis_cut` | accepted / no hang, price missing → fail closed, rate limit fails open |

Faults marked hard (`engine_timeout`, `execution_db_cut`, `execution_db_reset`) can hit an order in the middle of its path; `run --safe` leaves them out.

**Random chaos run** (`tools/chaos.sh run --minutes 5 --seed 42 --rate 5`): settles the system and takes the safety-check baseline, starts k6 (`chaos` profile), then repeats: pick a random fault (seeded), hold it 20-45 s, send a probe order 6 s in, remove it, wait until a probe order is accepted again (recovery time, at most 90 s), pause 5-12 s. Afterwards it settles (no UNKNOWN orders, positions caught up), runs the safety checks again and writes `logs/chaos/<run>/report.md` and `result.json`. Every fault is a Grafana annotation (tag `chaos`). The run passes only if every probe answered correctly and fast, every fault recovered on its own, k6 met the chaos SLO (no 500s, p99 < 5 s, max < 8 s, < 1% unexpected answers) and the safety checks found no new problem.

**Safety checks** (`tools/chaos.sh check`), read straight from both databases (`docker exec psql`) and the engine's book:

| Check | Rule |
|-------|------|
| I1 | each order's `filled_quantity` = sum of its trade records, as taker and as maker |
| I2 | `remaining = original - filled`, FILLED has nothing remaining, NEW and REJECTED have nothing filled |
| I3 | no order is still UNKNOWN once the engine answers again |
| I4 | every execution trade record is in position-service exactly once, and nothing extra |
| I5 | each `positions.net_quantity` = BUY minus SELL quantity of its processed trade records |
| I6 | resting LIMIT orders in the database (NEW, PARTIALLY_FILLED) = the engine's book, per side and price level |

Problems that already existed before a run (from older tests) are listed separately and do not fail it; `check --save` / `--since` do the same for the verify script.

**Found and fixed in this phase**

- A cut database made execution, position and auth answer 500, and a slow one could hold a request for up to 30 s (Hikari's default wait) or forever (no socket timeout). Now: `connectTimeout=3`, Hikari `connection-timeout: 3000`, and `DataAccessException` / `CannotCreateTransactionException` map to 503 with `Retry-After: 5` (no SQL or host details in the body).
- Under load, a database that stops answering still held orders for over 10 s: the pool never re-checks a busy connection, so queries waited on a dead socket. Now `socketTimeout` is 3 s (execution, auth) and 5 s (position).
- A fail-closed answer took 6 s when position-service was slow: execution retried its position check twice after each 2 s read timeout. Now it retries only quick failures (connection refused, instant 5xx), so a slow position-service fails closed in about 2 s.
- With its database cut, `GET /api/positions/{symbol}` did not answer within 6 s: each of its three queries waited 3 s for a connection. The read now runs in one read-only transaction, so it is one wait and a 503.

- The gateway could not reach market-data at all (`/api/market-data/**` answered 503): the container registered in Eureka under its own container hostname, which the gateway on the host cannot resolve. The load test was the first thing to read prices through the gateway. Now the container registers as `localhost:8081` (`EUREKA_INSTANCE_HOSTNAME`), and verify C1d checks the route.

- Through the gateway, a position read with its database cut took 11 s although position-service answered 503 in 3 s. The Tempo trace showed two calls to position-service 5 s apart: the gateway's default HTTP client (Apache HttpClient) retried GETs that got 503, after waiting out `Retry-After: 5`. Its pool of 5 connections per backend also queued orders for 10 s+ while execution was slow. The gateway keeps the Apache client but with automatic retries off and 100 connections per backend (`BackendHttpClientConfig`). A first try with the JDK client fixed the timing but broke trace propagation (the trace stopped at the gateway), so it was replaced.

- The first order after a cold start went UNKNOWN or was rejected: the gRPC channel to the engine (with its mTLS handshake) opened lazily on that first call, and the first read of a cold position-service took longer than its 2 s timeout. Execution now warms both right after start-up (`EngineWarmup`, the position check in the background until position-service answers, both bypassing the breakers), and execution and position start their web layer at boot (`load-on-startup`).

- Test runs piled up losses in the one dev account until the loss-limit kill switch halted BTC-USD (-51,955 USD realized, net -247 BTC): one-sided leftovers from a run traded against the next run at another price. Now the k6 pairs only sell after their buy is in and cancel the buy if the sell fails, every resting test order is cancelled after a load or chaos run (`tools/chaos.sh cleanup`), runs refuse to start while a kill switch is on (verify L0, C0), and `tools/stack.sh reset-data --yes` starts the dev trading data fresh. The loss limit counts all realized PnL since the start, not per day; a daily window is left for Phase 12.

**What the random run is built to catch** (watch the report): an order whose engine call timed out but matched anyway (I6 shows the engine book and the database disagree), a resting order hit as maker while it was UNKNOWN (I1), and a database failure after the engine matched but before the trade records were saved (I1, I6).

**Checks:** `tools/verify-all.sh --chaos` (C1-C14): wiring through Toxiproxy, k6 smoke SLO, seven single-fault drills with recovery, positions read with its database cut, UNKNOWN orders settled, trade records not lost during a polling cut, a seeded 3-minute random run, safety checks since the start, Grafana annotations. Static: S26-S31 (pinned images, localhost-only ports, tool and tests, database timeouts, 503 handlers).

**Limits:** faults are on TCP links, not inside processes (no CPU or memory pressure, no clock skew); one fault at a time; the market-data feed and Eureka are not proxied; the load test uses one user.

## 10g. Deployment, backups and the daily loss limit (Phase 12)

**Container stack** (`deploy/docker-compose.yml`, run with `tools/deploy.sh up|verify|status|logs|down|wipe --yes`)

| Piece | Detail |
|-------|--------|
| Images | One Dockerfile per service. Java: Maven build stage, `eclipse-temurin:21-jre` runtime, non-root user, heap follows the container limit (`MaxRAMPercentage=70`). Build context is `services/` so execution can reach the engine proto. Engine: Debian build with distro gRPC (CMake falls back to pkg-config when gRPC has no CMake config), runtime copies only the needed shared libraries. |
| Network | One private network. Only the gateway is published: `127.0.0.1:8080` (HTTPS) and `127.0.0.1:9080` (metrics). |
| Secrets | `env_file: ../certs/dev-secrets.env`; the database password is `DEPLOY_DB_PASSWORD` (generated). Nothing secret in the compose file (static check S34). |
| Certs | `certs/` mounted read-only. The engine, execution and the gateway read private keys (mode 600), so they run as the owner of `certs/` (`LB_UID`/`LB_GID`, set by `deploy.sh`). The engine cert now also has `DNS:engine`; `gen-dev-certs.sh` re-issues an older cert by itself. |
| Data | Named volumes for the three databases, the engine event log and the signal history. `down` keeps them, `wipe --yes` removes them. |
| Not included | Observability and chaos stacks (dev only). Tracing is off (`TRACING_SAMPLE_PROBABILITY=0.0`). The dev stack and this stack share ports: run one at a time. |

`tools/deploy.sh verify` checks D1-D9: all containers healthy, only the gateway published, no container runs as root, sign-in over HTTPS, 401 without a token, live price through the gateway, an order through gateway, execution and the engine (mTLS) rests and is cancelled, positions answer.

**Image pipeline** (`.github/workflows/images.yml`): builds all 8 images on PRs and `main`, Trivy image scan with the same gate as `security-scan.yml` (HIGH/CRITICAL, `ignore-unfixed`, `.trivyignore`). Only on `main` it pushes `ghcr.io/<owner>/ledgerbull-<service>:<sha>` and `:latest`, logging in with the job's own `GITHUB_TOKEN` (`packages: write`). No stored secret.

**Backups** (`tools/backup.sh`, `tools/restore.sh`)
- Backup: `pg_dump -Fc` of `ledgerbull_execution`, `ledgerbull_auth`, `ledgerbull_position`, plus `data/engine-events.log`, a `MANIFEST` and `SHA256SUMS`, in `backups/<UTC time>/` (mode 700, gitignored). The gateway is stopped for the few seconds it takes, so no order lands between the database dump and the engine-log copy. Keeps the newest `LB_BACKUP_KEEP` (default 7).
- Restore: checks every checksum first (nothing changes on a mismatch), stops the apps, `pg_restore --clean --single-transaction` into each database, puts the event log back, `stack.sh up`. The engine replays the log, so the book matches the restored orders.
- Drill: `tools/verify-all.sh --skip-build --backup` (B1-B8): order A before the backup, order B after; a backup with one changed byte is refused; after the restore A is back, B is 404, A is on the engine book, and `tools/chaos.sh check` passes.

**Daily loss limit** (position-service): `ledgerbull.risk.loss-window: ${RISK_LOSS_WINDOW:daily}`. In `daily` mode the kill switch looks at realized PnL since the start of the UTC day. Table `daily_realized_pnl` (Flyway V9) keeps each symbol's start and last value per day; a new day starts from the previous day's last value, so the first fill of a day counts in full. The first evaluation after the upgrade starts from the current value (old losses are not counted). `total` keeps the old behaviour. Clearing a tripped switch is still a manual admin call.

**Hosted demo** (Vercel): the `frontend/` site (overview, docs, help, and the `/trade` app with its in-browser engine and simulated prices) is deployed from GitHub with Root Directory `frontend`. It needs no environment variables and talks to no backend. `next.config.ts` adds basic security headers.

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

### Fixed in Phase 7

| # | Issue | Fix | Tests |
|---|-------|-----|-------|
| 10 | Fill ingestion was N+1 HTTP (list orders, then GET each) every poll. | Bulk `GET /api/execution/fills?after_id=&limit=` (2 DB queries per page) and an incremental cursor with a 500-id overlap. | `ExecutionFillsReadTest`, `FillIngestionServiceTest`, verify P7j |
| 11 | Composite fill key merged two identical trades. | Key is `fill:{execution fill id}`; legacy composite rows upgraded in place, not double counted. | `ProcessedFillWriterTest`, verify P7k |
| 12 | Lots were long-only; covering a short opened a long lot and lost the PnL. | Short (SELL) lots; BUY covers FIFO and realizes `(lot−buy)×qty`; flips handled; short unrealized. | `PositionServiceRecomputeTest` (+5) |

### Fixed in Phase 8

| # | Issue | Fix | Tests |
|---|-------|-----|-------|
| 13 | gRPC execution→engine was plaintext. | Mutual TLS (engine requires a CA-signed client cert). | verify P8o-P8q |
| 4b | Kill-switch reset and admin actions reachable by anyone who could reach the port. | Gateway JWT + ADMIN role, backends need the internal token. | `ApiGatewayApplicationTests`, verify P8i/P8l |

### Still open (documented, not blocking)

| # | Issue | Where | Severity | Target |
|---|-------|-------|----------|--------|
| 14 | Risk limits duplicated in two `application.yml` files; config-server is empty and unused. | execution + position config | Low | Phase 8/12 |
| 15 | Single-instance in-memory state (PositionClient cache, monitor dedup maps, ingest poller) blocks horizontal scaling. | documented inline | Medium | Future (before Kubernetes; an 8 GB Codespace cannot run replicas anyway) |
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
