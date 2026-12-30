#!/usr/bin/env bash
# LedgerBull acceptance check, Phases 0-12, end to end.
#
#   tools/verify-all.sh                unit suites + live checks (stack must be up: tools/stack.sh up)
#   tools/verify-all.sh --static-only  file and config checks only, no stack, no builds
#   tools/verify-all.sh --skip-build   live checks only (skip Maven / CMake / pytest)
#   tools/verify-all.sh --disruptive   also stop market-data briefly to prove signals fail closed
#   tools/verify-all.sh --resilience   Phase 9 failure drills (5-7 min): crashes and stops the engine,
#                                      position, execution, auth, signal and Redis one at a time,
#                                      checks fail-fast / fail-closed / clean 503s, then recovery
#   tools/verify-all.sh --observability  Phase 10 (about 2 min): Prometheus scrapes all 6 services,
#                                      trading metrics exist, Grafana + dashboard, one order is one
#                                      trace in Tempo across gateway/execution/position/engine, its
#                                      log line in Loki has the trace id, and stopping position-service
#                                      fires the ServiceDown alert (then it is started again)
#   tools/verify-all.sh --chaos        Phase 11 (10-12 min): Toxiproxy faults one at a time (slow, cut,
#                                      timeouts on engine, databases, Redis, position), a k6 smoke load
#                                      with SLOs, a seeded 3-minute random chaos run while k6 trades,
#                                      and safety checks on the databases and the engine book
#   tools/verify-all.sh --backup       Phase 12 (4-6 min): backup, a tampered backup is refused, restore,
#                                      orders placed after the backup are gone, the book and the
#                                      safety checks agree again. (Container stack: tools/deploy.sh verify)
#   tools/verify-all.sh --pipeline     also run the full Phase 7 pipeline with real paper trades:
#                                      restarts the signal service with the runner ON (test hooks),
#                                      buys 1 and sells 1 through execution + risk, then restarts it OFF
#
# Phase 8: the gateway is HTTPS + JWT and backends need the internal token, so this script
# loads certs/dev-secrets.env and sends the token on direct calls (curl wrapper below).
# It signs in as admin, and registers one throwaway TRADER user (p8_<time>) per run.
#
# Live checks send REAL orders to execution-service. They create rows in ledgerbull_execution:
# one resting BUY that is then cancelled, one order rejected pre-trade for size, and one far
# resting BUY tagged STRATEGY that is then cancelled. --pipeline adds 2 resting orders and 2
# strategy MARKET orders that fill against them (net position ends where it started).
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"; cd "$ROOT"
STATIC=0; SKIP_BUILD=0; DISRUPT=0; PIPELINE=0; RESIL=0; OBS=0; CHAOS=0; BACKUP=0
for a in "$@"; do case $a in --static-only) STATIC=1;; --skip-build) SKIP_BUILD=1;; --disruptive) DISRUPT=1;; --pipeline) PIPELINE=1;; --resilience) RESIL=1;; --observability) OBS=1;; --chaos) CHAOS=1;; --backup) BACKUP=1;; esac; done

# Secrets are loaded only for the live checks (below), never for the unit suites: an exported
# INTERNAL_SERVICE_TOKEN would turn the token check on inside the Spring/pytest test runs.
CA="$ROOT/certs/ca.crt"; GW=https://localhost:8080; TOKEN=""
export CA GW TOKEN
# Direct calls to backends carry the internal token (the gateway strips and re-adds it).
# Phase 12: every call has a 60 s limit, so one stuck request fails its check instead of hanging the run.
curl() { if [[ -n ${INTERNAL_SERVICE_TOKEN:-} ]]; then command curl -m 60 -H "X-Internal-Token: $INTERNAL_SERVICE_TOKEN" "$@"; else command curl -m 60 "$@"; fi; }
# Calls through the gateway: HTTPS with our CA and the current JWT.
gw() { command curl -s --cacert "$CA" -H "Authorization: Bearer $TOKEN" "$@"; }
export -f curl gw
login() { command curl -s --cacert "$CA" -XPOST "$GW/api/auth/$1" -H 'Content-Type: application/json' -d "{\"username\":\"$2\",\"password\":\"$3\"}"; }

PASS=0; FAIL=0; SKIP=0; ROWS=()
rec() { ROWS+=("$1|$2|$3"); case $2 in PASS) PASS=$((PASS+1));; FAIL) FAIL=$((FAIL+1));; *) SKIP=$((SKIP+1));; esac; }
check() { local id=$1 name=$2; shift 2; if "$@" >/tmp/lb_verify.out 2>&1; then rec "$id $name" PASS ""; else rec "$id $name" FAIL "$(tail -c 160 /tmp/lb_verify.out | tr '\n' ' ')"; fi; }
j() { python3 -c "import json,sys; d=json.load(sys.stdin); $1"; }
psql_exec() { docker exec ledgerbull-postgres psql -U ledgerbull -d ledgerbull_execution -tAc "$1" 2>/dev/null | tr -d ' '; }
psql_pos()  { docker exec ledgerbull-position-postgres psql -U ledgerbull -d ledgerbull_position -tAc "$1" 2>/dev/null | tr -d ' '; }
net_pos()   { curl -s localhost:8083/api/positions/BTC-USD | python3 -c 'import json,sys
try: print(json.load(sys.stdin).get("net_quantity",0))
except Exception: print(0)'; }
wait_net()  { for _ in $(seq 30); do [ "$(net_pos)" = "$1" ] && return 0; sleep 1; done; echo "net is $(net_pos), wanted $1"; return 1; }
post_order() { curl -s -XPOST localhost:8082/api/execution/orders -H 'Content-Type: application/json' -d "$1"; }
new_id() { echo "$(date +%s%3N)$((RANDOM % 90 + 10))"; }

echo "== Static checks =="
check S1 "repo layout"            test -f services/matching-engine/CMakeLists.txt -a -f services/execution-service/pom.xml -a -f services/position-service/pom.xml
check S2 "signal service present" test -f services/strategy-signal-service/app/main.py -a -f services/strategy-signal-service/requirements.txt
check S3 "python deps pinned"     bash -c '! grep -vE "^(#|$|[A-Za-z0-9_.-]+==[0-9][^ ]*$)" services/strategy-signal-service/requirements.txt'
check S4 "gateway route /api/signals" grep -q "Path=/api/signals/\*\*" services/api-gateway/src/main/resources/application.yml
check S5 "only trading client calls execution" bash -c '[ "$(grep -rl --include="*.py" "/api/execution" services/strategy-signal-service/app)" = services/strategy-signal-service/app/clients/trading.py ]'
check S6 "no .env tracked"        bash -c '! git ls-files 2>/dev/null | grep -E "(^|/)\.env($|\.)" | grep -v "\.env\.example"'
check S7 "Trivy gate unchanged"   grep -q "HIGH,CRITICAL" .github/workflows/security-scan.yml
check S8 "CI runs signal tests"   grep -q "python-signal-service" .github/workflows/lint.yml
check S9 "strategy OFF by default" grep -q '_env_bool("STRATEGY_ENABLED", False)' services/strategy-signal-service/app/config.py
check S10 "long-only by default"  grep -q '_env_bool("STRATEGY_ALLOW_SHORT", False)' services/strategy-signal-service/app/config.py
check S11 "gateway route /api/strategy" grep -q "/api/strategy/\*\*" services/api-gateway/src/main/resources/application.yml
check S13 "no certs or keys tracked" bash -c '! git ls-files 2>/dev/null | grep -E "(^certs/|\.(key|p12|pem)$)"'
check S14 "certs/ is gitignored"    bash -c 'git check-ignore -q certs/dev-secrets.env'
check S15 "gateway HTTPS by default" grep -q 'enabled: ${GATEWAY_TLS_ENABLED:true}' services/api-gateway/src/main/resources/application.yml
check S16 "stack runs engine mTLS"  grep -q 'ENGINE_TLS_ENABLED=true' tools/stack.sh
check S17 "circuit breakers in 3 Java services" bash -c 'for s in execution-service position-service api-gateway; do grep -q resilience4j-circuitbreaker services/$s/pom.xml || exit 1; done'
check S18 "engine runs under the supervisor" grep -q 'tools/supervise.sh engine' tools/stack.sh
check S19 "engine gRPC calls have a deadline" grep -q 'withDeadlineAfter' services/execution-service/src/main/java/com/ledgerbull/execution/client/MatchingEngineClient.java
check S20 "failure drills present" test -f tools/resilience-drills.sh
check S21 "metrics + tracing in 5 Java services" bash -c 'for s in execution-service position-service api-gateway auth-service market-data-service; do grep -q micrometer-registry-prometheus services/$s/pom.xml && grep -q micrometer-tracing-bridge-otel services/$s/pom.xml || { echo $s; exit 1; }; done'
check S22 "observability images pinned (no :latest)" bash -c '[ "$(grep -c "image:" observability/docker-compose.yml)" = 6 ] && ! grep -E "image: .*:latest" observability/docker-compose.yml'
if command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
  check S23 "Prometheus config + alert rules valid (promtool)" docker run --rm --user "$(id -u):$(id -g)" -v "$ROOT/observability/prometheus:/p:ro" --entrypoint promtool prom/prometheus:v3.5.0 check config /p/prometheus.yml
else
  rec "S23 promtool check" SKIP "docker not available"
fi
check S24 "dashboard JSON valid" python3 -c 'import json,sys; d=json.load(open("observability/grafana/dashboards/ledgerbull-overview.json")); assert d["uid"]=="ledgerbull-overview" and len(d["panels"])>=15'
check S25 "gateway actuator on admin port only" grep -q 'port: ${GATEWAY_MANAGEMENT_PORT:9080}' services/api-gateway/src/main/resources/application.yml
check S26 "chaos images pinned (toxiproxy, k6)" bash -c 'grep -q "image: ghcr.io/shopify/toxiproxy:[0-9]" chaos/docker-compose.yml && grep -q "K6_IMAGE = \"grafana/k6:[0-9]" tools/chaos/chaos.py'
check S27 "Toxiproxy listens on 127.0.0.1 only" bash -c 'grep -q "\"-host=127.0.0.1\"" chaos/docker-compose.yml && ! grep -q "ports:" chaos/docker-compose.yml && python3 -c "import json; assert all(p[\"listen\"].startswith(\"127.0.0.1:\") for p in json.load(open(\"chaos/toxiproxy.json\")))"'
check S28 "chaos tool compiles, k6 script present" bash -c 'python3 -B -c "import ast; ast.parse(open(\"tools/chaos/chaos.py\").read())" && test -f chaos/k6/trading.js && python3 -c "import json; assert len(json.load(open(\"chaos/toxiproxy.json\")))==6"'
check S29 "database timeouts in 3 services" bash -c 'for s in execution-service position-service auth-service; do grep -q "socketTimeout=[0-9]" services/$s/src/main/resources/application.yml && grep -q "connection-timeout: 3000" services/$s/src/main/resources/application.yml || { echo $s; exit 1; }; done'
check S30 "database outage answers 503 in 3 services" bash -c 'grep -q "CannotCreateTransactionException" services/execution-service/src/main/java/com/ledgerbull/execution/web/error/ExecutionExceptionHandler.java && test -f services/position-service/src/main/java/com/ledgerbull/position/web/error/DatabaseUnavailableHandler.java && test -f services/auth-service/src/main/java/com/ledgerbull/auth/web/error/DatabaseUnavailableHandler.java'
check S31 "chaos tool unit tests" python3 -B -m unittest discover -s tools/chaos
check S32 "gateway HTTP client: no hidden retries, big pool" grep -q "disableAutomaticRetries" services/api-gateway/src/main/java/com/ledgerbull/apigateway/http/BackendHttpClientConfig.java
# Phase 12: containers, image pipeline, backups, daily loss limit
check S33 "Dockerfile for all 8 services, none runs as root" bash -c 'for s in matching-engine eureka-server market-data-service execution-service position-service auth-service api-gateway strategy-signal-service; do f=services/$s/Dockerfile; test -f $f && grep -qE "^USER [a-z0-9]" $f && ! grep -qE "^USER (root|0)" $f || { echo $s; exit 1; }; done'
check S34 "deploy stack: only gateway published, 127.0.0.1, no passwords" bash -c '[ "$(grep -cE "^\s+- \"127\.0\.0\.1:" deploy/docker-compose.yml)" = 2 ] && ! grep -qE "^\s+- \"?[0-9]+:[0-9]+" deploy/docker-compose.yml && ! grep -qiE "(PASSWORD|SECRET|TOKEN):\s+[^$ ]" deploy/docker-compose.yml'
check S35 "image pipeline: Trivy gate, push only on main" bash -c 'f=.github/workflows/images.yml; grep -q "HIGH,CRITICAL" $f && grep -q "exit-code: .1." $f && grep -q "github.ref == .refs/heads/main." $f && grep -q "packages: write" $f'
check S36 "backup + restore tools, backups/ gitignored" bash -c 'test -x tools/backup.sh -a -x tools/restore.sh -a -f tools/backup-drill.sh && git check-ignore -q backups/x && grep -q "sha256sum --quiet -c" tools/restore.sh'
check S37 "loss limit is per UTC day by default" bash -c 'grep -q "RISK_LOSS_WINDOW:daily" services/position-service/src/main/resources/application.yml && test -f services/position-service/src/main/resources/db/migration/V9__create_daily_realized_pnl_table.sql'
check S38 "engine cert valid for its container name" grep -q "DNS:engine" tools/gen-dev-certs.sh
check S12 "Phase 7 migrations"    test -f services/execution-service/src/main/resources/db/migration/V3__add_source_to_orders.sql -a -f services/position-service/src/main/resources/db/migration/V8__add_execution_fill_id_to_processed_fills.sql

if [[ $STATIC == 0 && $SKIP_BUILD == 0 ]]; then
  echo "== Unit suites (Phases 0-11) =="
  for svc in eureka-server config-server api-gateway market-data-service execution-service position-service auth-service; do
    echo "   running $svc tests..."
    check "U-$svc" "mvn test" mvn -B -ntp -q -f "services/$svc/pom.xml" test
  done
  check U-engine "C++ order_book_tests" bash -c 'cmake -S services/matching-engine -B services/matching-engine/build -DCMAKE_BUILD_TYPE=Release >/dev/null && cmake --build services/matching-engine/build -j"$(nproc)" >/dev/null && cd services/matching-engine && ./build/order_book_tests'
  SIG=services/strategy-signal-service
  if [[ ! -x $SIG/venv/bin/pytest ]]; then python3 -m venv $SIG/venv && $SIG/venv/bin/pip install -q -r $SIG/requirements.txt -r $SIG/requirements-dev.txt; fi
  check U-signal-lint "ruff"   bash -c "cd $SIG && venv/bin/ruff check ."
  check U-signal-test "pytest" bash -c "cd $SIG && venv/bin/pytest -q"
fi

if [[ $STATIC == 0 ]]; then
  echo "== Live checks =="
  if [[ -f certs/dev-secrets.env ]]; then set -a; source certs/dev-secrets.env; set +a
  else echo "   certs/dev-secrets.env missing: run tools/stack.sh up first"; fi
  TOKEN=$(login login "${LEDGERBULL_ADMIN_USERNAME:-admin}" "${LEDGERBULL_ADMIN_PASSWORD:-}" | j 'print(d["access_token"])' 2>/dev/null || echo "")
  # Phase 11: a tripped kill switch rejects every order, so many checks below would fail for that
  # one reason. Say so first, with the fix.
  check L0 "trading allowed (no kill switch on; else: tools/stack.sh reset-data --yes)" tools/chaos.sh guard
  export TOKEN
  # Phase 1: live market data
  check P1a "latest BTC price"  bash -c "curl -sf localhost:8081/api/market-data/latest/BTC-USD | python3 -c 'import json,sys; assert json.load(sys.stdin)[\"price\"]>0'"
  check P1b "history endpoint"  bash -c "curl -sf 'localhost:8081/api/market-data/history/BTC-USD?minutes=5' | python3 -c 'import json,sys; d=json.load(sys.stdin); assert isinstance(d,list) and d'"
  check P1c "Redis latest:price" bash -c "[ -n \"\$(docker exec ledgerbull-redis redis-cli GET latest:price:BTC-USD)\" ]"

  PX=$(curl -sf localhost:8081/api/market-data/latest/BTC-USD | j 'print(round(d["price"]*0.95,2))' 2>/dev/null || echo "")
  # Phase 2-3: order goes through risk, rests on the C++ book, can be queried and cancelled
  if [[ -n $PX ]]; then
    OID=$(new_id)
    check P2a "submit resting LIMIT BUY" bash -c "curl -sf -XPOST localhost:8082/api/execution/orders -H 'Content-Type: application/json' -d '{\"order_id\":\"$OID\",\"symbol\":\"BTC-USD\",\"side\":\"BUY\",\"type\":\"LIMIT\",\"price\":$PX,\"quantity\":1}' | python3 -c 'import json,sys; d=json.load(sys.stdin); assert d[\"accepted\"] and d[\"resting_quantity\"]==1, d'"
    check P3a "query order (source MANUAL)" bash -c "curl -sf localhost:8082/api/execution/orders/$OID | python3 -c 'import json,sys; d=json.load(sys.stdin); assert d[\"status\"] in (\"NEW\",\"PARTIALLY_FILLED\") and d[\"source\"]==\"MANUAL\", d'"
    check P3b "cancel order" bash -c "curl -sf -XPOST localhost:8082/api/execution/orders/$OID/cancel >/dev/null && curl -sf localhost:8082/api/execution/orders/$OID | python3 -c 'import json,sys; assert json.load(sys.stdin)[\"status\"]==\"CANCELLED\"'"
    check P3c "order book endpoint" curl -sf localhost:8082/api/execution/book/BTC-USD
  else
    rec "P2-P3 orders" SKIP "no live price"
  fi
  # Phase 4: positions
  check P4a "all positions" bash -c "curl -sf localhost:8083/api/positions | python3 -c 'import json,sys; json.load(sys.stdin)'"
  check P4b "BTC position (200, or 404 if never traded)" bash -c 'c=$(curl -s -o /dev/null -w %{http_code} localhost:8083/api/positions/BTC-USD); [ "$c" = 200 ] || [ "$c" = 404 ]'
  # Phase 5: pre-trade risk rejects an oversized order (max-order-quantity 1000)
  if [[ -n $PX ]]; then
    OID2=$(new_id)
    check P5a "pre-trade size reject" bash -c "curl -s -XPOST localhost:8082/api/execution/orders -H 'Content-Type: application/json' -d '{\"order_id\":\"$OID2\",\"symbol\":\"BTC-USD\",\"side\":\"BUY\",\"type\":\"LIMIT\",\"price\":$PX,\"quantity\":1001}' | python3 -c 'import json,sys; d=json.load(sys.stdin); assert (d.get(\"accepted\") is False and d.get(\"reject_reason\")) or \"exceeds max\" in str(d.get(\"error\",\"\")), d'"
  fi
  [[ -x scripts/verify-phase5f.sh ]] && check P5b "Phase 5F gate (your local script)" ./scripts/verify-phase5f.sh --skip-build || rec "P5b Phase 5F gate" SKIP "scripts/ is gitignored; copy it from your Mac to run it"

  # Phase 6: signals
  BEFORE=$(psql_exec "select count(*) from orders")
  check P6a "signal health"  bash -c "curl -sf localhost:8084/health | python3 -c 'import json,sys; d=json.load(sys.stdin); assert d[\"status\"]==\"UP\" and d[\"market_data_reachable\"], d'"
  check P6b "signal shape"   bash -c "curl -sf localhost:8084/api/signals/BTC-USD | python3 -c '
import json,sys; d=json.load(sys.stdin)
assert d[\"status\"] in (\"OK\",\"UNAVAILABLE\"), d
if d[\"status\"]==\"OK\":
    assert d[\"signal\"] in (\"BUY\",\"SELL\",\"HOLD\") and 0<=d[\"prob_up\"]<=1 and d[\"model\"][\"model_version\"]
else:
    assert d[\"signal\"] is None and d[\"reason\"]
print(d[\"status\"], d.get(\"signal\"), d.get(\"model_used\"), d.get(\"reason\"))'"
  check P6c "through gateway (HTTPS + JWT)" gw -f $GW/api/signals/BTC-USD
  check P6d "Redis signal:latest + TTL" bash -c 't=$(docker exec ledgerbull-redis redis-cli TTL signal:latest:BTC-USD); [ "$t" -ge 1 ] && [ "$t" -le 120 ] && docker exec ledgerbull-redis redis-cli GET signal:latest:BTC-USD | python3 -c "import json,sys; json.load(sys.stdin)"'
  check P6e "model metadata" bash -c "curl -sf localhost:8084/api/signals/model | python3 -c 'import json,sys; json.load(sys.stdin)'"
  check P6f "unknown symbol is 404" bash -c '[ "$(curl -s -o /dev/null -w %{http_code} localhost:8084/api/signals/DOGE-USD)" = 404 ]'
  if [[ $DISRUPT == 1 ]]; then
    echo "   (disruptive) stopping market-data for 130 s..."
    docker stop ledgerbull-market-data-service >/dev/null
    sleep 130
    check P6g "fail-closed when feed is gone" bash -c "curl -sf localhost:8084/api/signals/BTC-USD | python3 -c 'import json,sys; d=json.load(sys.stdin); assert d[\"status\"]==\"UNAVAILABLE\", d'"
    docker start ledgerbull-market-data-service >/dev/null
  fi
  AFTER=$(psql_exec "select count(*) from orders")
  check P6h "signals placed no orders" test -n "$BEFORE" -a "$BEFORE" = "$AFTER"

  # Phase 7: strategy runner, durable history, source tag, bulk fills, fill-id keys
  ENABLED=$(curl -sf localhost:8084/api/strategy/status | j 'print(str(d["enabled"]).lower())' 2>/dev/null || echo "")
  check P7a "strategy status" bash -c "curl -sf localhost:8084/api/strategy/status | python3 -c 'import json,sys; d=json.load(sys.stdin); assert d[\"mode\"] in (\"LONG_ONLY\",\"LONG_SHORT\") and d[\"symbols\"], d; print(\"enabled\", d[\"enabled\"], d[\"mode\"])'"
  check P7b "through gateway (HTTPS + JWT)" gw -f $GW/api/strategy/status
  B7=$(psql_exec "select count(*) from orders")
  check P7c "dry run decides, sends nothing" bash -c "curl -sf -XPOST 'localhost:8084/api/strategy/run-once?dry_run=true' | python3 -c 'import json,sys; d=json.load(sys.stdin); assert d and d[0][\"decision\"] in (\"HOLD\",\"SKIP\",\"DRY_RUN\"), d; print(d[0][\"decision\"], d[0][\"reason\"])'"
  A7=$(psql_exec "select count(*) from orders")
  check P7d "dry run placed no orders" test -n "$B7" -a "$B7" = "$A7"
  if [[ $ENABLED == false ]]; then
    check P7e "live run refused while OFF" bash -c '[ "$(curl -s -o /dev/null -w %{http_code} -XPOST "localhost:8084/api/strategy/run-once?dry_run=false")" = 409 ]'
  else
    rec "P7e live run refused while OFF" SKIP "runner is ON in this stack"
  fi
  check P7f "decisions saved"  bash -c "curl -sf 'localhost:8084/api/strategy/decisions?limit=3' | python3 -c 'import json,sys; d=json.load(sys.stdin); assert d and d[0][\"reason\"], d'"
  check P7g "signal history on disk" bash -c "test -s services/strategy-signal-service/data/ledgerbull-signals.db && curl -sf 'localhost:8084/api/signals/BTC-USD/history?limit=2' | python3 -c 'import json,sys; assert json.load(sys.stdin)'"
  if [[ -n $PX ]]; then
    OID3=$(new_id)
    check P7h "order tagged source STRATEGY" bash -c "curl -sf -XPOST localhost:8082/api/execution/orders -H 'Content-Type: application/json' -d '{\"order_id\":\"$OID3\",\"symbol\":\"BTC-USD\",\"side\":\"BUY\",\"type\":\"LIMIT\",\"price\":$PX,\"quantity\":1,\"source\":\"STRATEGY\"}' >/dev/null && curl -sf localhost:8082/api/execution/orders/$OID3 | python3 -c 'import json,sys; d=json.load(sys.stdin); assert d[\"source\"]==\"STRATEGY\", d' && curl -sf -XPOST localhost:8082/api/execution/orders/$OID3/cancel >/dev/null"
  fi
  check P7i "bad source rejected" bash -c '[ "$(curl -s -o /dev/null -w %{http_code} -XPOST localhost:8082/api/execution/orders -H "Content-Type: application/json" -d "{\"order_id\":\"$(date +%s%3N)7\",\"symbol\":\"BTC-USD\",\"side\":\"BUY\",\"type\":\"MARKET\",\"quantity\":1,\"source\":\"BOT\"}")" = 400 ]'
  check P7j "bulk fills endpoint" bash -c "curl -sf 'localhost:8082/api/execution/fills?after_id=0&limit=5' | python3 -c 'import json,sys; d=json.load(sys.stdin); assert set(d)=={\"fills\",\"next_after_id\",\"has_more\"}, d; assert all(\"id\" in f and \"taker_side\" in f for f in d[\"fills\"]), d'"
  sleep 6  # one ingestion poll
  LEGACY=$(psql_pos "select count(*) from processed_fills where execution_fill_id is null")
  check P7k "trade records keyed by fill id" test "$LEGACY" = 0

  # Phase 8: security hardening
  check P8a "admin sign-in returns a JWT" test -n "$TOKEN"
  check P8b "gateway is HTTPS (trusted by our CA)" bash -c '[ "$(command curl -s -o /dev/null -w %{http_code} --cacert "$CA" $GW/api/positions)" = 401 ]'
  check P8c "plain HTTP to gateway refused" bash -c 'c=$(command curl -s -o /dev/null -w %{http_code} http://localhost:8080/api/positions); [ "$c" != 200 ] && [ "$c" != 401 ]'
  check P8d "no token is 401" bash -c '[ "$(command curl -s -o /dev/null -w %{http_code} --cacert "$CA" $GW/api/execution/book/BTC-USD)" = 401 ]'
  check P8e "valid token reads positions" bash -c '[ "$(gw -o /dev/null -w %{http_code} $GW/api/positions)" = 200 ]'
  check P8f "tampered token is 401" bash -c 'sig=${TOKEN##*.}; c=${sig:0:1}; [ "$c" = A ] && n=B || n=A; bad="${TOKEN%.*}.${n}${sig:1}"
    [ "$(command curl -s -o /dev/null -w %{http_code} --cacert "$CA" -H "Authorization: Bearer $bad" $GW/api/positions)" = 401 ]'
  TU="p8_$(date +%s)"; TP="trader-pass-$(date +%N)"
  TTOKEN=$(login register "$TU" "$TP" | j 'print(d["access_token"] if d.get("role")=="TRADER" else "")' 2>/dev/null || echo "")
  check P8g "register gives a TRADER token" test -n "$TTOKEN"
  export TTOKEN TU
  tgw() { command curl -s --cacert "$CA" -H "Authorization: Bearer $TTOKEN" "$@"; }
  export -f tgw
  check P8h "trader can read" bash -c '[ "$(tgw -o /dev/null -w %{http_code} $GW/api/positions)" = 200 ]'
  check P8i "trader blocked from admin action (403)" bash -c '[ "$(tgw -o /dev/null -w %{http_code} -XPOST "$GW/api/strategy/run-once?dry_run=true")" = 403 ]'
  check P8j "admin can do admin action" bash -c '[ "$(gw -o /dev/null -w %{http_code} -XPOST "$GW/api/strategy/run-once?dry_run=true")" = 200 ]'
  check P8k "wrong password and unknown user look the same" bash -c '
    a=$(command curl -s --cacert "$CA" -XPOST $GW/api/auth/login -H "Content-Type: application/json" -d "{\"username\":\"$TU\",\"password\":\"wrong-password-xx\"}")
    b=$(command curl -s --cacert "$CA" -XPOST $GW/api/auth/login -H "Content-Type: application/json" -d "{\"username\":\"nobody_$TU\",\"password\":\"wrong-password-xx\"}")
    echo "$a"; [ "$a" = "$b" ] && echo "$a" | grep -q "invalid username or password"'
  check P8l "backends refuse calls without internal token" bash -c 'for u in localhost:8082/api/execution/book/BTC-USD localhost:8083/api/positions localhost:8084/api/signals/BTC-USD localhost:8085/api/auth/me; do [ "$(command curl -s -o /dev/null -w %{http_code} $u)" = 401 ] || { echo "$u not 401"; exit 1; }; done'
  check P8m "health stays open" bash -c '[ "$(command curl -s -o /dev/null -w %{http_code} localhost:8083/actuator/health)" = 200 ] && [ "$(command curl -s -o /dev/null -w %{http_code} localhost:8084/health)" = 200 ]'
  # Phase 11: chaos mode raises the order limit on purpose (one load-test user), so 429 cannot fire.
  if [[ -f logs/chaos.mode ]]; then
    rec "P8n order rate limit returns 429" SKIP "chaos mode on: limit raised for the load test"
  else
    check P8n "order rate limit returns 429" bash -c 'for i in $(seq 65); do tgw -o /dev/null -w "%{http_code}\n" -XPOST -H "Content-Type: application/json" -d "{}" $GW/api/execution/orders; done | sort | uniq -c | tee /dev/stderr | grep -q " 429"'
  fi
  check P8o "engine refuses plaintext gRPC" bash -c '! command curl -s -m 5 --http2-prior-knowledge -o /dev/null http://localhost:50051/'
  check P8p "engine refuses TLS without client cert" bash -c '! python3 tools/tls-probe.py 127.0.0.1 50051 "$CA"'
  check P8q "engine accepts the execution client cert" python3 tools/tls-probe.py 127.0.0.1 50051 "$CA" certs/execution-client.crt certs/execution-client.key

  if [[ $PIPELINE == 1 && -n $PX ]]; then
    echo "   (pipeline) restarting the signal service with the runner ON and test hooks..."
    # AUTO_RUN=false: the timer loop never trades on real signals during the test; only the
    # forced signals below place orders.
    STRATEGY_ENABLED=true STRATEGY_AUTO_RUN=false STRATEGY_TEST_HOOKS=true STRATEGY_COOLDOWN_SECONDS=0 STRATEGY_MAX_ORDERS_PER_HOUR=1000 tools/stack.sh restart-signal >/dev/null
    N0=$(net_pos)
    ASK=$(curl -sf localhost:8081/api/market-data/latest/BTC-USD | j 'print(round(d["price"]*1.002,2))')
    BID=$(curl -sf localhost:8081/api/market-data/latest/BTC-USD | j 'print(round(d["price"]*0.998,2))')
    post_order "{\"order_id\":\"$(new_id)\",\"symbol\":\"BTC-USD\",\"side\":\"SELL\",\"type\":\"LIMIT\",\"price\":$ASK,\"quantity\":1}" >/dev/null
    check P7l "runner BUY: signal -> order -> fill" bash -c "curl -sf -XPOST 'localhost:8084/api/strategy/run-once?signal_override=BUY' | python3 -c 'import json,sys; d=json.load(sys.stdin)[0]; assert d[\"decision\"]==\"ORDER\" and d[\"side\"]==\"BUY\" and d[\"order_result\"]==\"ACCEPTED\" and d[\"filled_qty\"]==1, d; print(d[\"order_id\"])' > /tmp/lb_p7_oid && curl -sf localhost:8082/api/execution/orders/\$(cat /tmp/lb_p7_oid) | python3 -c 'import json,sys; d=json.load(sys.stdin); assert d[\"source\"]==\"STRATEGY\" and d[\"status\"]==\"FILLED\", d'"
    check P7m "position picked up the BUY" wait_net "$((N0 + 1))"
    post_order "{\"order_id\":\"$(new_id)\",\"symbol\":\"BTC-USD\",\"side\":\"BUY\",\"type\":\"LIMIT\",\"price\":$BID,\"quantity\":1}" >/dev/null
    check P7n "runner SELL closes it" bash -c "curl -sf -XPOST 'localhost:8084/api/strategy/run-once?signal_override=SELL' | python3 -c 'import json,sys; d=json.load(sys.stdin)[0]; assert d[\"decision\"]==\"ORDER\" and d[\"side\"]==\"SELL\" and d[\"filled_qty\"]==1, d'"
    check P7o "position back to start" wait_net "$N0"
    if [[ $N0 -le 0 ]]; then
      check P7p "long-only: SELL with nothing held is skipped" bash -c "curl -sf -XPOST 'localhost:8084/api/strategy/run-once?signal_override=SELL' | python3 -c 'import json,sys; d=json.load(sys.stdin)[0]; assert d[\"decision\"]==\"SKIP\" and \"long-only\" in d[\"reason\"], d'"
    else
      rec "P7p long-only SELL skip" SKIP "BTC net is $N0 (not flat), rule covered by pytest"
    fi
    echo "   (pipeline) restarting the signal service with the runner OFF..."
    env -u STRATEGY_ENABLED -u STRATEGY_TEST_HOOKS -u STRATEGY_COOLDOWN_SECONDS -u STRATEGY_AUTO_RUN -u STRATEGY_MAX_ORDERS_PER_HOUR tools/stack.sh restart-signal >/dev/null
    check P7q "runner OFF again" bash -c "curl -sf localhost:8084/api/strategy/status | python3 -c 'import json,sys; assert json.load(sys.stdin)[\"test_hooks\"] is False'"
  elif [[ $PIPELINE == 1 ]]; then
    rec "P7l-q pipeline" SKIP "no live price"
  fi

  # Phase 9: failure drills (break one thing at a time, check degrade + recover)
  if [[ $RESIL == 1 ]]; then
    # shellcheck disable=SC1091
    source tools/resilience-drills.sh
  fi

  # Phase 10: metrics, dashboards, traces, logs and alerts
  if [[ $OBS == 1 ]]; then
    # shellcheck disable=SC1091
    source tools/observability-checks.sh
  fi

  # Phase 11: chaos and load (Toxiproxy faults, k6 SLOs, random run, safety checks)
  if [[ $CHAOS == 1 ]]; then
    # shellcheck disable=SC1091
    source tools/chaos-checks.sh
  fi

  # Phase 12: backup and restore drill (last: it restarts the whole stack)
  if [[ $BACKUP == 1 ]]; then
    # shellcheck disable=SC1091
    source tools/backup-drill.sh
  fi
fi

echo
printf '%-44s %-5s %s\n' CHECK RESULT DETAIL
for r in "${ROWS[@]}"; do IFS='|' read -r a b c <<<"$r"; printf '%-44s %-5s %s\n' "$a" "$b" "$c"; done
echo
echo "PASS $PASS  FAIL $FAIL  SKIP $SKIP"
[[ $FAIL == 0 ]]
