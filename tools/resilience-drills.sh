# shellcheck shell=bash
# Phase 9 failure drills. Sourced by tools/verify-all.sh --resilience (uses its helpers:
# check, rec, curl wrapper with the internal token, gw, j, post_order, new_id, PX, psql_exec).
#
# Each drill breaks ONE thing on purpose, checks the system degrades the way it should
# (fail fast, fail closed, clean 503, keep serving what it still can), then brings it back
# and checks it recovers by itself. Takes about 5-7 minutes.

ms()        { date +%s%3N; }
hcode()     { curl -s -o /dev/null -w '%{http_code}' "$@"; }
gcode()     { gw -o /dev/null -w '%{http_code}' "$@"; }
st_exec()   { curl -s localhost:8082/actuator/health | j "print(d['components']['$1']['details']['state'])" 2>/dev/null; }
st_pos()    { curl -s localhost:8083/actuator/health | j "print(d['components']['$1']['details']['state'])" 2>/dev/null; }
st_gw()     { gw "$GW/api/gateway/circuits" | j "print(d['$1']['state'])" 2>/dev/null; }
st_sig()    { curl -s localhost:8084/health | j "print(d['circuits']['$1']['state'])" 2>/dev/null; }
is()        { [ "$($1 "$2")" = "$3" ]; }                       # is st_exec matchingEngine OPEN
wait_until(){ local secs=$1; shift; for _ in $(seq "$secs"); do "$@" >/dev/null 2>&1 && return 0; sleep 1; done; "$@"; }
limit_json(){ echo "{\"order_id\":\"$1\",\"symbol\":\"BTC-USD\",\"side\":\"BUY\",\"type\":\"LIMIT\",\"price\":$PX,\"quantity\":1}"; }
limit_code(){ hcode -XPOST localhost:8082/api/execution/orders -H 'Content-Type: application/json' -d "$(limit_json "$1")"; }
order_st()  { curl -s "localhost:8082/api/execution/orders/$1" | j 'print(d["status"])' 2>/dev/null; }
cancel()    { curl -s -XPOST "localhost:8082/api/execution/orders/$1/cancel" >/dev/null; }
bid_at_px() { curl -s localhost:8082/api/execution/book/BTC-USD | python3 -c "import json,sys; d=json.load(sys.stdin); assert any(abs(l['price']-$PX)<0.005 for l in d['bids']), d"; }
no_bid_at_px() { ! bid_at_px; }
accepts_order() { local id; id=$(new_id); [ "$(limit_code "$id")" = 200 ] && cancel "$id"; }
fast() {    # fast MAX_MS CMD... : command must finish under MAX_MS
  local max=$1; shift; local t0; t0=$(ms); "$@" >/dev/null 2>&1; local took=$(( $(ms) - t0 )); echo "took ${took}ms"; [ "$took" -lt "$max" ]
}
login_code() { command curl -s -o /dev/null -w '%{http_code}' --cacert "$CA" -XPOST "$GW/api/auth/login" -H 'Content-Type: application/json' -d "{\"username\":\"${LEDGERBULL_ADMIN_USERNAME:-admin}\",\"password\":\"${LEDGERBULL_ADMIN_PASSWORD:-}\"}"; }
export -f login_code

if [[ -z $PX ]]; then
  rec "R* resilience drills" SKIP "no live price"
  return 0
fi

echo "   (resilience) R1-R3: probes, duplicate ids, UNKNOWN orders..."
# R1: health probes
check R1a "liveness + readiness probes" bash -c '[ "$(curl -s -o /dev/null -w %{http_code} localhost:8082/actuator/health/liveness)" = 200 ] && [ "$(curl -s -o /dev/null -w %{http_code} localhost:8082/actuator/health/readiness)" = 200 ] && [ "$(curl -s -o /dev/null -w %{http_code} localhost:8083/actuator/health/readiness)" = 200 ]'
check R1b "breakers visible and CLOSED" bash -c "[ \"\$(curl -s localhost:8082/actuator/health | python3 -c \"import json,sys; d=json.load(sys.stdin)['components']; print(d['matchingEngine']['details']['state'], d['positionService']['details']['state'])\")\" = 'CLOSED CLOSED' ]"

# R2: the same order id twice is never placed twice (safe client retries)
DUP=$(new_id)
limit_code "$DUP" >/dev/null
check R2 "same order id twice -> 409, one row" bash -c "[ \"\$(curl -s -o /dev/null -w %{http_code} -XPOST localhost:8082/api/execution/orders -H 'Content-Type: application/json' -d '$(limit_json "$DUP")')\" = 409 ] && [ \"\$(docker exec ledgerbull-postgres psql -U ledgerbull -d ledgerbull_execution -tAc \"select count(*) from orders where order_id='$DUP'\" | tr -d ' ')\" = 1 ]"
cancel "$DUP"

# R3: an order with UNKNOWN outcome (engine timeout) is settled when the engine answers
UNK=$(new_id)
limit_code "$UNK" >/dev/null
psql_exec "update orders set status='UNKNOWN' where order_id='$UNK'" >/dev/null
check R3a "UNKNOWN order is settled (cancelled off the book)" wait_until 30 bash -c "[ \"\$(curl -s localhost:8082/api/execution/orders/$UNK | python3 -c 'import json,sys; print(json.load(sys.stdin)[\"status\"])')\" = CANCELLED ]"
check R3b "and it is really gone from the book" no_bid_at_px

echo "   (resilience) R4: engine crash (kill -9) -> supervisor restart + event-log replay..."
KEEP=$(new_id)
limit_code "$KEEP" >/dev/null
check R4a "resting order on the book before the crash" bid_at_px
R0=$(cat logs/engine.restarts 2>/dev/null || echo 0)
tools/stack.sh crash-engine >/dev/null 2>&1
sleep 1
check R4b "supervisor restarted the engine" wait_until 30 bash -c "[ \"\$(cat logs/engine.restarts 2>/dev/null || echo 0)\" -gt $R0 ] && (echo >/dev/tcp/127.0.0.1/50051)"
check R4c "book rebuilt from the event log (order still there)" wait_until 30 bid_at_px
cancel "$KEEP"

echo "   (resilience) R5: engine outage -> fail fast, breaker OPEN, self-recovery..."
tools/stack.sh stop engine >/dev/null 2>&1
check R5a "engine stopped cleanly (graceful drain)" wait_until 10 grep -q "Server stopped cleanly" logs/engine.log  # the line is written just after the port closes
OUT_IDS=()
for _ in $(seq 6); do id=$(new_id); OUT_IDS+=("$id"); limit_code "$id" >/dev/null; done
check R5b "orders during outage get 503" bash -c "[ \"\$(curl -s -o /dev/null -w %{http_code} -XPOST localhost:8082/api/execution/orders -H 'Content-Type: application/json' -d '$(limit_json "$(new_id)")')\" = 503 ]"
check R5c "breaker OPEN in /actuator/health" is st_exec matchingEngine OPEN
check R5d "open breaker fails fast (<300 ms)" fast 300 curl -s -XPOST localhost:8082/api/execution/orders -H 'Content-Type: application/json' -d "$(limit_json "$(new_id)")"
check R5e "outage orders marked REJECTED (never reached engine)" bash -c "[ \"\$(curl -s localhost:8082/api/execution/orders/${OUT_IDS[0]} | python3 -c 'import json,sys; print(json.load(sys.stdin)[\"status\"])')\" = REJECTED ]"
check R5f "order history still readable (DB path works)" bash -c '[ "$(curl -s -o /dev/null -w %{http_code} "localhost:8082/api/execution/orders?size=5")" = 200 ]'
check R5g "book read is a clean 503" bash -c '[ "$(curl -s -o /dev/null -w %{http_code} localhost:8082/api/execution/book/BTC-USD)" = 503 ]'
tools/stack.sh start engine >/dev/null 2>&1
check R5h "recovers by itself: order accepted again" wait_until 45 accepts_order
check R5i "breaker back to CLOSED" wait_until 15 is st_exec matchingEngine CLOSED

echo "   (resilience) R6: position-service outage -> orders fail closed, fast..."
tools/stack.sh stop position >/dev/null 2>&1
check R6pre "position-service is really down" bash -c '! (echo >/dev/tcp/127.0.0.1/8083) 2>/dev/null'
sleep 2  # let execution's 1 s position cache expire, so every order below must ask position-service
for _ in $(seq 6); do limit_code "$(new_id)" >/dev/null; done
check R6a "order rejected fail-closed" bash -c "b=\$(curl -s -XPOST localhost:8082/api/execution/orders -H 'Content-Type: application/json' -d '$(limit_json "$(new_id)")'); echo \"\$b\"; echo \"\$b\" | grep -q 'position data unavailable'"
check R6b "positionService breaker OPEN" wait_until 10 is st_exec positionService OPEN
check R6c "reject is fast (<300 ms, no retries/timeouts)" fast 300 curl -s -XPOST localhost:8082/api/execution/orders -H 'Content-Type: application/json' -d "$(limit_json "$(new_id)")"
for _ in $(seq 6); do gcode "$GW/api/positions" >/dev/null; done
# (Eureka may already have dropped the instance, so only the status code is checked here;
#  the gateway breaker itself is checked deterministically in R10 on a URL route.)
check R6d "gateway: 503 for positions, not 500" bash -c '[ "$(gw -o /dev/null -w %{http_code} $GW/api/positions)" = 503 ]'
tools/stack.sh start position >/dev/null 2>&1
check R6f "orders accepted again after restart" wait_until 60 accepts_order
check R6g "gateway serves positions again" wait_until 120 bash -c '[ "$(gw -o /dev/null -w %{http_code} $GW/api/positions)" = 200 ]'

echo "   (resilience) R7: execution-service outage -> positions keep serving..."
tools/stack.sh stop execution >/dev/null 2>&1
check R7a "positions still readable" bash -c '[ "$(curl -s -o /dev/null -w %{http_code} localhost:8083/api/positions)" = 200 ]'
check R7b "position-service breaker to execution OPEN" wait_until 40 is st_pos executionService OPEN
check R7c "gateway: 503 for execution, not 500" bash -c '[ "$(gw -o /dev/null -w %{http_code} $GW/api/execution/book/BTC-USD)" = 503 ]'
tools/stack.sh start execution >/dev/null 2>&1
check R7d "fill polling recovers (breaker CLOSED)" wait_until 90 is st_pos executionService CLOSED
check R7e "orders work again" wait_until 60 accepts_order

echo "   (resilience) R8: Redis outage -> rate limit fails open, risk fails closed..."
docker stop ledgerbull-redis >/dev/null
sleep 2
check R8a "gateway still serves reads" bash -c '[ "$(gw -o /dev/null -w %{http_code} $GW/api/positions)" = 200 ]'
check R8b "order rejected: no market price (fail-closed)" bash -c "curl -s -XPOST localhost:8082/api/execution/orders -H 'Content-Type: application/json' -d '$(limit_json "$(new_id)")' | grep -q 'market price unavailable'"
check R8c "reject is fast without Redis (<1500 ms)" fast 1500 curl -s -XPOST localhost:8082/api/execution/orders -H 'Content-Type: application/json' -d "$(limit_json "$(new_id)")"
check R8d "signals still served (cache down is not fatal)" bash -c '[ "$(curl -s -o /dev/null -w %{http_code} localhost:8084/api/signals/BTC-USD)" = 200 ]'
docker start ledgerbull-redis >/dev/null
check R8e "Redis back, orders accepted again" wait_until 60 accepts_order

echo "   (resilience) R9: auth-service outage -> signed-in users keep working..."
tools/stack.sh stop auth >/dev/null 2>&1
check R9a "login is a clean 503" bash -c '[ "$(login_code)" = 503 ]'
# Print the code so a failure says why (401 = token check, 429 = rate limit window, 503 = backend).
check R9b "existing JWT still works (stateless)" bash -c 'for _ in 1 2 3; do c=$(gw -o /dev/null -w %{http_code} $GW/api/positions); [ "$c" = 200 ] && exit 0; echo "HTTP $c"; sleep 3; done; exit 1'
tools/stack.sh start auth >/dev/null 2>&1
# One login after the port is up (login is rate limited to 10/min per IP, so no busy loop).
check R9c "login works again" bash -c 'for _ in 1 2 3 4 5; do [ "$(login_code)" = 200 ] && exit 0; sleep 4; done; exit 1'

echo "   (resilience) R10: signal-service outage -> gateway fails fast..."
tools/stack.sh stop signal >/dev/null 2>&1
for _ in $(seq 6); do gcode "$GW/api/signals/BTC-USD" >/dev/null; done
check R10a "gateway breaker for signal service OPEN" is st_gw strategy-signal-service OPEN
check R10b "open circuit answers fast (<200 ms) with circuit open" bash -c "t0=\$(date +%s%3N); b=\$(gw \$GW/api/signals/BTC-USD); t=\$((\$(date +%s%3N)-t0)); echo \"\$t ms \$b\"; [ \$t -lt 200 ] && echo \"\$b\" | grep -q 'circuit open'"
check R10c "other services unaffected" bash -c '[ "$(gw -o /dev/null -w %{http_code} $GW/api/positions)" = 200 ]'
tools/stack.sh restart-signal >/dev/null 2>&1
check R10d "signals back through the gateway" wait_until 45 bash -c '[ "$(gw -o /dev/null -w %{http_code} $GW/api/signals/BTC-USD)" = 200 ]'

echo "   (resilience) R11: strategy runner with execution down -> no orders, breaker opens..."
tools/stack.sh stop execution >/dev/null 2>&1
STRATEGY_ENABLED=true STRATEGY_AUTO_RUN=false STRATEGY_TEST_HOOKS=true STRATEGY_COOLDOWN_SECONDS=0 STRATEGY_MAX_ORDERS_PER_HOUR=1000 CIRCUIT_FAILURE_THRESHOLD=2 tools/stack.sh restart-signal >/dev/null 2>&1
# Long-only and flat would SKIP before sending; BUY reaches the order step.
for _ in 1 2 3; do curl -s -XPOST 'localhost:8084/api/strategy/run-once?signal_override=BUY' >/dev/null; done
check R11a "runner breaker to execution OPEN" is st_sig execution-service OPEN
check R11b "last decision says circuit open, no order sent" bash -c "curl -s 'localhost:8084/api/strategy/decisions?limit=1' | grep -q 'circuit open'"
tools/stack.sh start execution >/dev/null 2>&1
env -u STRATEGY_ENABLED -u STRATEGY_TEST_HOOKS -u STRATEGY_COOLDOWN_SECONDS -u STRATEGY_AUTO_RUN -u STRATEGY_MAX_ORDERS_PER_HOUR -u CIRCUIT_FAILURE_THRESHOLD tools/stack.sh restart-signal >/dev/null 2>&1
check R11c "stack fully back: order accepted" wait_until 60 accepts_order
check R11d "runner OFF again" bash -c "curl -s localhost:8084/api/strategy/status | python3 -c 'import json,sys; assert json.load(sys.stdin)[\"test_hooks\"] is False'"
