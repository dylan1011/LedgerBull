# LedgerBull — Phase 5F QA Report

**Date:** 2026-11-12  
**Scope:** Phase 5F (loss-limit kill switch) acceptance, plus full-system regression, code review, security, scalability and data-integrity review of everything built through Phase 5.  
**Verdict:** **GREEN.** All gates pass after fixes. Nine defects fixed in this pass; eight items remain open and are scheduled to later phases (see §5).

---

## 1. Gate results

| Gate | Result |
|------|--------|
| `scripts/verify-phase5f.sh` v2 (code existence, unit suites, live kill-switch E2E, security, scalability, integrity, docs) | 151 PASS / 0 FAIL / 5 WARN / 4 SKIP |
| `scripts/qa-full-suite.sh` (behavioural regression, state-aware) | 14 PASS / 0 FAIL / 4 SKIP (skips: account over position limit masks crossing/fat-finger/notional; run `--reset` for a clean slate) |
| `scripts/test-risk-checks-live.sh` | all PASS |
| execution-service JUnit | 44 tests, 0 failures (2 skipped live-engine tests) |
| position-service JUnit | 28 tests, 0 failures (was 3) |
| market-data-service JUnit | 1 test, 0 failures |
| matching-engine C++ suite | 31 tests, 0 failures (was 28) |
| Trivy fs (HIGH/CRITICAL) | 0 findings |
| npm audit (prod, high+) | clean |

Warnings (accepted, phase-scoped): reset endpoint unauthenticated when `RISK_ADMIN_TOKEN` unset (local dev); gRPC plaintext both directions (Phase 8); N+1 fill ingestion (Phase 7); position-limit state masks some live checks.

Opt-in disruptive checks (`--disruptive`, `--failover`, `--trip-live`) were **not** run in this pass; the fail-closed paths they cover are proven at unit level (`RiskEngineTest`).

---

## 2. Phase 5F acceptance (what was proven live)

1. Simulated trip via SQL → `GET /api/positions/BTC-USD` reports `risk_status=KILLED`.
2. Execution rejects LIMIT and MARKET orders on the halted symbol with `symbol BTC-USD halted: loss limit breached`.
3. Reset without `confirm:true`, or with no body → 400, and the kill is **not** cleared.
4. Reset with `confirm:true` → 200 `ACTIVE`, `reset_at` stamped, exactly one `KILL_RESET` audit row.
5. Trading resumes after reset (next rejection is the position limit, not the halt).
6. Second reset → 200 with **no** new audit row (idempotent).
7. With `RISK_ADMIN_TOKEN` set, reset without/with wrong token → 401 (verified by the gate when the env var is present).
8. Automatic trip path proven at unit level: `PostTradeRiskMonitorTest` (breach → event → `tripKill`; no spam; materially-worse; recovery/re-breach; DB seeding; exception isolation).

---

## 3. Defects found and fixed

| # | Severity | Defect | Fix |
|---|----------|--------|-----|
| 1 | High | Pre-trade position check rejected risk-reducing orders; an over-limit book could never be unwound (reproduced live). | `RiskEngine.reducesExposure()` exemption; sign flips still capped. 17 unit tests. |
| 2 | High | C++ engine unsynchronised under multi-threaded gRPC server. | Mutex across all handlers. Concurrency probe passes. |
| 3 | Medium | WAL checksum `std::hash` not stable across toolchains. | FNV-1a 64 + legacy fallback; vector, legacy-load and tamper tests. |
| 4 | Medium | Position already in breach at startup never evaluated (no breach row, no kill trip) until a new fill arrived. | `StartupRecompute` on `ApplicationReadyEvent`. Live: `POSITION_BREACH` recorded on restart. |
| 5 | Medium | Monitor failure inside recompute tx → `UnexpectedRollbackException` at commit. | Evaluation in its own `REQUIRES_NEW` transaction. |
| 6 | Medium | Reset endpoint unauthenticated. | Optional `X-Risk-Admin-Token` (constant-time compare), startup WARN when unset. Full authn remains Phase 8. |
| 7 | Medium | Redis latest price never expired; dead feed → stale quote used for risk/PnL. | 120 s TTL on `latest:price:*`; container rebuilt. Readers already fail closed on a missing key. |
| 8 | Low | `resetKill` on an ACTIVE symbol fabricated a `KILL_RESET` audit row. | No-op unless KILLED. |
| 9 | Low | position-service JUnit context could not load; no coverage for FIFO PnL, monitor, kill switch. | Mocks completed; 25 new tests. |
| 10 | Low | `lsof -ti:<port>` in restart helpers also matched clients; restarting execution killed position-service. | `-sTCP:LISTEN` everywhere. |

---

## 4. Code review notes (through Phase 5)

**Strengths.** Integer-tick money end to end; fail-closed defaults; save-before-engine ordering; write-ahead log with replay and corrupt-tail tolerance; idempotent ingestion via unique constraint; append-only audit tables; bounded buffers and off-thread cache writes in market-data; `ddl-auto: validate` everywhere; SHA-pinned CI actions; dated, base-image-only CVE suppressions; parameterised SQL only.

**Observations not changed (by design or deferred).**
- Lots are long-only; a net short is tracked but never realises PnL on cover.
- Fill idempotency key is a composite; execution should expose fill `id`.
- Risk limits duplicated across two services' YAML; config-server unused.
- Engine throughput is one core (mutex). Correct, not fast. Lock-free SPSC queue is the Phase 9+ path.
- Execution's `OrderStateService` ignores invalid transitions silently (logs WARN); acceptable for now but should surface as a metric in Phase 10.
- `PositionClient` 1 s cache means a kill trip can take up to 1 s to be enforced on execution. Acceptable; document in runbooks.

---

## 5. Open items (not blocking Phase 5)

| # | Item | Severity | Target |
|---|------|----------|--------|
| 1 | N+1 fill ingestion; needs bulk `GET /api/execution/fills?since=`. | Medium | Phase 7 |
| 2 | gRPC plaintext (execution ↔ engine); reset endpoint behind a shared token only. | Medium | Phase 8 |
| 3 | Single-instance in-memory state (position cache, dedup maps, poller) — no horizontal scale without Redis/leader election. | Medium | Phase 9 |
| 4 | Composite fill idempotency key. | Low | Phase 7 |
| 5 | Long-only lots. | Low | Phase 7 |
| 6 | Risk-limit duplication / unused config-server. | Low | Phase 8/12 |
| 7 | Compose covers only market-data; api-gateway has no actuator. | Low | Phase 12 |
| 8 | `scripts/` and `data/` gitignored — QA scripts are not version-controlled. **Decision needed.** | Low | now |

---

## 6. How to re-run

```bash
# from repo root, stack up
./scripts/verify-phase5f.sh              # full gate (unit suites + live + security + scalability)
./scripts/verify-phase5f.sh --skip-build # live-only, faster
RISK_ADMIN_TOKEN=secret ./scripts/verify-phase5f.sh --skip-build   # also proves the 401 path (restart position-service with the same env first)
./scripts/qa-full-suite.sh --reset       # clean-slate behavioural regression (TRUNCATES position tables)
```

Side effects of a run: a handful of REJECTED order rows, one `KILL_RESET` audit row, and a brief (≈2 s) simulated KILLED state on BTC-USD that the gate clears itself.

---

## 7. Live state after this pass

- Engine rebuilt and restarted on the same WAL (replayed cleanly). execution-service, position-service and the market-data container restarted on the new code.
- BTC-USD: `risk_status=ACTIVE`, net 12014 (over the 10 000 cap from earlier breach testing), one `POSITION_BREACH` row now recorded. To exercise acceptance/crossing checks fully, either reduce the position or run `qa-full-suite.sh --reset`.
- Nothing committed or pushed.
