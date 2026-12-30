# LedgerBull Phase 11 chaos checks. Sourced by tools/verify-all.sh --chaos (about 10-12 min).
# Needs check, rec, gw, curl, j, post_order, new_id and the stack from tools/stack.sh up.
#
# What it proves:
#   C1     the apps really reach the engine through Toxiproxy (cut the link -> 503, back -> 200)
#   C2     k6 smoke load meets the normal SLO (p95 order < 300 ms, no 5xx, < 1% rejected)
#   C3-C9  one fault at a time: the probe order gets the correct answer fast (fail fast /
#          fail closed, never a 500, never a hang), and orders work again afterwards on their own
#   C10    an UNKNOWN order (engine slower than the deadline) is settled after the fault
#   C11    trade records made while position-service could not poll still reach it afterwards
#   C12    a seeded random chaos run (k6 trading + random faults) passes probes, SLO and safety checks
#   C13    safety checks: no new problem in the databases or the engine book since the start
#   C14    the faults are marked on the Grafana dashboard
#
# If chaos mode was off, it is turned on for the checks and off again at the end (the apps
# restart twice, about 1-2 minutes each).

CHAOS_WAS_ON=0; [[ -f logs/chaos.mode ]] && CHAOS_WAS_ON=1
if [[ $CHAOS_WAS_ON == 0 ]]; then
  echo "   (chaos) turning chaos mode on (restarts execution, position, gateway)..."
  tools/stack.sh chaos on >/tmp/lb_chaos_on.log 2>&1 || echo "   chaos on failed, see /tmp/lb_chaos_on.log"
fi
CBASE=/tmp/lb_chaos_baseline.json
tools/chaos.sh clear >/dev/null 2>&1
tools/chaos.sh cleanup >/dev/null 2>&1
# With a kill switch on, every order is rejected and all the checks below fail for that one reason.
check C0 "trading allowed (no kill switch on; else: tools/stack.sh reset-data --yes)" tools/chaos.sh guard
tools/chaos.sh check --settle 60 --save "$CBASE" >/tmp/lb_chaos_base.out 2>&1 || true
CHAOS_T0=$(date +%s)

# probe_expect "200 400" 3000  -> one probe order, PASS if the status is allowed and fast enough
probe_expect() {
  local allowed=$1 limit=$2 out s ms
  out=$(tools/chaos.sh probe 2>&1) || { echo "probe failed: $out"; return 1; }
  s=$(echo "$out" | python3 -c 'import json,sys; print(json.load(sys.stdin)["status"])')
  ms=$(echo "$out" | python3 -c 'import json,sys; print(json.load(sys.stdin)["ms"])')
  echo "HTTP $s in $ms ms (allowed: $allowed, < $limit ms)"
  [[ " $allowed " == *" $s "* ]] && (( ms < limit ))
}
# recovered: after a fault, orders are accepted again within 60 s without any manual step
recovered() {
  for _ in $(seq 30); do
    [[ "$(tools/chaos.sh probe 2>/dev/null | python3 -c 'import json,sys; print(json.load(sys.stdin)["status"])' 2>/dev/null)" == 200 ]] && return 0
    sleep 2
  done
  echo "orders still not accepted 60 s after the fault"; return 1
}
export -f probe_expect recovered

# fault_check ID NAME FAULT "allowed" limit_ms
fault_check() {
  local id=$1 name=$2 fault=$3 allowed=$4 limit=$5
  tools/chaos.sh fault "$fault" >/dev/null
  sleep 4  # let timeouts and breakers react
  check "$id" "$name" probe_expect "$allowed" "$limit"
  tools/chaos.sh clear >/dev/null
  check "${id}r" "  ...and orders work again by themselves" recovered
}

echo "   (chaos) C1-C2: Toxiproxy wiring, k6 smoke load SLO..."
check C1a "6 Toxiproxy links up, apps wired through them" bash -c 'tools/chaos.sh status | grep -c " up " | grep -qx 6 && tools/chaos.sh status | grep -q "wired through Toxiproxy: yes"'
tools/chaos.sh fault engine_cut >/dev/null; sleep 2
check C1b "engine link cut -> order gets 503 fast" probe_expect "503" 1500
tools/chaos.sh clear >/dev/null
check C1c "link back -> orders accepted again" recovered
check C1d "gateway serves market data (market-data found in Eureka)" bash -c 'for _ in $(seq 20); do c=$(gw -o /dev/null -w "%{http_code}" "$GW/api/market-data/latest/BTC-USD"); [ "$c" = 200 ] && exit 0; sleep 3; done; echo "HTTP $c"; exit 1'
check C2 "k6 smoke load: p95 < 300 ms, no 5xx, < 1% rejected" bash -c 'tools/chaos.sh load smoke'

echo "   (chaos) C3-C9: one fault at a time (fail fast, fail closed, recover)..."
fault_check C3 "engine 300 ms slow -> still accepted"            engine_slow      "200"     2500
fault_check C4 "position check too slow -> fail closed fast"     position_timeout "400 503" 3500
fault_check C5 "position-service cut -> fail closed fast"        position_cut     "400 503" 1500
fault_check C6 "execution DB cut -> clean 503, not 500"          execution_db_cut "503"     5000
fault_check C7 "position DB cut -> fail closed, not 500"         position_db_cut  "400 503" 3500
fault_check C8 "Redis too slow -> no hang, no 500"               redis_timeout    "200 400 503" 3000
tools/chaos.sh fault position_db_cut >/dev/null; sleep 4
check C9 "positions read with position DB cut -> 503, not 500" bash -c 'c=$(gw -o /dev/null -w "%{http_code}" --max-time 6 "$GW/api/positions/BTC-USD"); echo "HTTP $c"; [ "$c" = 503 ]'
tools/chaos.sh clear >/dev/null; sleep 3

echo "   (chaos) C10-C11: UNKNOWN orders settled, trade records not lost..."
tools/chaos.sh fault engine_timeout >/dev/null; sleep 2
check C10a "engine slower than deadline -> 504 (outcome unknown)" probe_expect "503 504" 3500
tools/chaos.sh clear >/dev/null
check C10b "UNKNOWN orders settled within 60 s" bash -c 'for _ in $(seq 30); do [ "$(docker exec ledgerbull-postgres psql -U ledgerbull -d ledgerbull_execution -tAc "select count(*) from orders where status='"'"'UNKNOWN'"'"'")" = 0 ] && exit 0; sleep 2; done; echo "UNKNOWN orders left"; exit 1'
recovered >/dev/null 2>&1
tools/chaos.sh fault execution_api_cut >/dev/null
PXA=$(command curl -s localhost:8081/api/market-data/latest/BTC-USD | j 'print(round(d["price"],2))' 2>/dev/null || echo "")
post_order "{\"order_id\":\"$(new_id)\",\"symbol\":\"BTC-USD\",\"side\":\"BUY\",\"type\":\"LIMIT\",\"price\":${PXA:-1},\"quantity\":1}" >/dev/null
post_order "{\"order_id\":\"$(new_id)\",\"symbol\":\"BTC-USD\",\"side\":\"SELL\",\"type\":\"LIMIT\",\"price\":${PXA:-1},\"quantity\":1}" >/dev/null
sleep 15
tools/chaos.sh clear >/dev/null
check C11 "trade records made during a polling cut reach positions" bash -c 'tools/chaos.sh check --settle 90 --since '"$CBASE"' | grep -E "^  I4 .*PASS"'

echo "   (chaos) C12: random chaos run (3 min, seed 7, k6 trading while faults hit)..."
check C12 "random chaos run: probes, recovery, SLO, safety checks" bash -c 'tools/chaos.sh run --minutes 3 --seed 7 --rate 4 | tee /tmp/lb_chaos_run.out | tail -3; grep -q "^RESULT PASS" /tmp/lb_chaos_run.out'

echo "   (chaos) C13-C14: safety checks since the start, Grafana annotations..."
check C13 "safety checks: no new problems (I1-I6)" tools/chaos.sh check --settle 120 --since "$CBASE"
check C14 "faults marked on the Grafana dashboard" bash -c 'command curl -s -u "admin:${GRAFANA_ADMIN_PASSWORD:-}" "http://localhost:3001/api/annotations?tags=chaos&from=$(( '"$CHAOS_T0"' * 1000 ))&limit=500" | python3 -c "import json,sys; n=len(json.load(sys.stdin)); print(n, \"annotations\"); sys.exit(0 if n >= 1 else 1)"'

tools/chaos.sh clear >/dev/null 2>&1
tools/chaos.sh cleanup >/dev/null 2>&1
if [[ $CHAOS_WAS_ON == 0 ]]; then
  echo "   (chaos) turning chaos mode off again..."
  tools/stack.sh chaos off >/tmp/lb_chaos_off.log 2>&1 || echo "   chaos off failed, see /tmp/lb_chaos_off.log"
fi
