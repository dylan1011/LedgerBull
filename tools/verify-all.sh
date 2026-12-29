#!/usr/bin/env bash
# LedgerBull acceptance check, Phases 0-6, end to end.
#
#   tools/verify-all.sh                unit suites + live checks (stack must be up: tools/stack.sh up)
#   tools/verify-all.sh --static-only  file and config checks only, no stack, no builds
#   tools/verify-all.sh --skip-build   live checks only (skip Maven / CMake / pytest)
#   tools/verify-all.sh --disruptive   also stop market-data briefly to prove signals fail closed
#
# Live checks send REAL orders to execution-service. They create rows in ledgerbull_execution:
# one resting BUY that is then cancelled, and one order rejected pre-trade for size.
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"; cd "$ROOT"
STATIC=0; SKIP_BUILD=0; DISRUPT=0
for a in "$@"; do case $a in --static-only) STATIC=1;; --skip-build) SKIP_BUILD=1;; --disruptive) DISRUPT=1;; esac; done

PASS=0; FAIL=0; SKIP=0; ROWS=()
rec() { ROWS+=("$1|$2|$3"); case $2 in PASS) PASS=$((PASS+1));; FAIL) FAIL=$((FAIL+1));; *) SKIP=$((SKIP+1));; esac; }
check() { local id=$1 name=$2; shift 2; if "$@" >/tmp/lb_verify.out 2>&1; then rec "$id $name" PASS ""; else rec "$id $name" FAIL "$(tail -c 160 /tmp/lb_verify.out | tr '\n' ' ')"; fi; }
j() { python3 -c "import json,sys; d=json.load(sys.stdin); $1"; }
psql_exec() { docker exec ledgerbull-postgres psql -U ledgerbull -d ledgerbull_execution -tAc "$1" 2>/dev/null | tr -d ' '; }
new_id() { echo "$(date +%s%3N)$((RANDOM % 90 + 10))"; }

echo "== Static checks =="
check S1 "repo layout"            test -f services/matching-engine/CMakeLists.txt -a -f services/execution-service/pom.xml -a -f services/position-service/pom.xml
check S2 "signal service present" test -f services/strategy-signal-service/app/main.py -a -f services/strategy-signal-service/requirements.txt
check S3 "python deps pinned"     bash -c '! grep -vE "^(#|$|[A-Za-z0-9_.-]+==[0-9][^ ]*$)" services/strategy-signal-service/requirements.txt'
check S4 "gateway route /api/signals" grep -q "Path=/api/signals/\*\*" services/api-gateway/src/main/resources/application.yml
check S5 "signal svc never calls execution" bash -c '! grep -rnE "/api/execution|:8082" services/strategy-signal-service/app'
check S6 "no .env tracked"        bash -c '! git ls-files 2>/dev/null | grep -E "(^|/)\.env($|\.)" | grep -v "\.env\.example"'
check S7 "Trivy gate unchanged"   grep -q "HIGH,CRITICAL" .github/workflows/security-scan.yml
check S8 "CI runs signal tests"   grep -q "python-signal-service" .github/workflows/lint.yml

if [[ $STATIC == 0 && $SKIP_BUILD == 0 ]]; then
  echo "== Unit suites (Phases 0-6) =="
  for svc in eureka-server config-server api-gateway market-data-service execution-service position-service; do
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
  # Phase 1: live market data
  check P1a "latest BTC price"  bash -c "curl -sf localhost:8081/api/market-data/latest/BTC-USD | python3 -c 'import json,sys; assert json.load(sys.stdin)[\"price\"]>0'"
  check P1b "history endpoint"  bash -c "curl -sf 'localhost:8081/api/market-data/history/BTC-USD?minutes=5' | python3 -c 'import json,sys; d=json.load(sys.stdin); assert isinstance(d,list) and d'"
  check P1c "Redis latest:price" bash -c "[ -n \"\$(docker exec ledgerbull-redis redis-cli GET latest:price:BTC-USD)\" ]"

  PX=$(curl -sf localhost:8081/api/market-data/latest/BTC-USD | j 'print(round(d["price"]*0.95,2))' 2>/dev/null || echo "")
  # Phase 2-3: order goes through risk, rests on the C++ book, can be queried and cancelled
  if [[ -n $PX ]]; then
    OID=$(new_id)
    check P2a "submit resting LIMIT BUY" bash -c "curl -sf -XPOST localhost:8082/api/execution/orders -H 'Content-Type: application/json' -d '{\"order_id\":\"$OID\",\"symbol\":\"BTC-USD\",\"side\":\"BUY\",\"type\":\"LIMIT\",\"price\":$PX,\"quantity\":1}' | python3 -c 'import json,sys; d=json.load(sys.stdin); assert d[\"accepted\"] and d[\"resting_quantity\"]==1, d'"
    check P3a "query order"  bash -c "curl -sf localhost:8082/api/execution/orders/$OID | python3 -c 'import json,sys; d=json.load(sys.stdin); assert d[\"status\"] in (\"NEW\",\"PARTIALLY_FILLED\"), d'"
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
  check P6c "through gateway" curl -sf localhost:8080/api/signals/BTC-USD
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
fi

echo
printf '%-44s %-5s %s\n' CHECK RESULT DETAIL
for r in "${ROWS[@]}"; do IFS='|' read -r a b c <<<"$r"; printf '%-44s %-5s %s\n' "$a" "$b" "$c"; done
echo
echo "PASS $PASS  FAIL $FAIL  SKIP $SKIP"
[[ $FAIL == 0 ]]
