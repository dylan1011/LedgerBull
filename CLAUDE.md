# LedgerBull — Claude Code project instructions

@docs/PROJECT.md

## Working rules for this repo

- `docs/PROJECT.md` is the authoritative handoff guide. Keep it current when behaviour, ports, endpoints, migrations, or risk config change.
- Follow the established patterns in execution-service and position-service rather than inventing new ones: fail-closed on dependency failure, integer-tick money, snake_case JSON record DTOs, Flyway `V{n}__` migrations, append-only audit tables, `@Transactional` only at atomic-unit boundaries.
- Risk logic lives in execution-service (pre-trade) and position-service (post-trade). Do not populate the empty `risk-service/`, `alert-service/`, `position-pnl-service/` dirs without an explicit decision.
- `strategy-signal-service/` is populated (Phases 6-7, Python, port 8084). Scoring never places orders. Only the Phase 7 runner sends orders, only through execution-service REST, only from `app/clients/trading.py`. Keep it OFF and long-only by default (`STRATEGY_ENABLED=false`, `STRATEGY_ALLOW_SHORT=false`). Verify with `cd services/strategy-signal-service && ruff check . && pytest -q`.
- Phase 8 security: never commit anything in `certs/` (dev CA, keys, `dev-secrets.env`); secrets come only from env vars. Keep gateway HTTPS on by default, engine mTLS on in `tools/stack.sh`, and every backend `/api/**` behind the internal token. New admin actions must be added to the gateway `SecurityConfig` as ADMIN.
- Do not weaken CI gates: Trivy stays `HIGH,CRITICAL` with `exit-code: 1`; `.trivyignore` only for dated, unfixable base-image CVEs; prefer version bumps.
- Never commit or push unless asked. Never run `--failover` or any script that stops services unless asked.
- Order IDs are numeric non-zero strings. Live probes against execution create real REJECTED/FILLED rows in `ledgerbull_execution`; say so when you do it.

## Verify before claiming done

- Java: `mvn -B -ntp test` in the touched service. position-service tests exclude DB/Redis autoconfig, so every repository the context needs must be mocked in `PositionServiceTestConfiguration`.
- C++: `cmake --build services/matching-engine/build && ./services/matching-engine/build/order_book_tests`.
- Live: `./scripts/stack-up.sh --status`, then the matching `scripts/verify-phase*.sh` from repo root. Note `scripts/` and `data/` are gitignored, so these scripts exist only on this machine.

## Open issues (as of 2026-11-12, after the Phase 5F QA pass)

See the issue register in `docs/PROJECT.md` §16a. Fixed: reducing-order exemption, engine mutex, FNV WAL checksum, reset admin token, Redis price TTL, monitor transaction isolation, idempotent reset, test coverage. Fixed in Phase 7: N+1 fill ingestion, composite fill key, long-only lots. Still open: plaintext gRPC (Phase 8), single-instance state (Phase 9), gitignored `scripts/`.

## QA gate

`tools/verify-all.sh` (committed) checks Phases 0-6 on any machine: static checks, all unit suites, and live checks. `tools/stack.sh up|status|down` starts the stack in order.


`./scripts/verify-phase5f.sh` from repo root is the acceptance gate. Run it after any change to risk, positions, or the engine. `--skip-build` skips unit suites; `--static-only` needs no stack. Live sections send real orders and briefly set the symbol KILLED via SQL, then reset it. The optional `trivy fs` step takes several minutes.
