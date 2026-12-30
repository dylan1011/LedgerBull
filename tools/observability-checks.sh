# LedgerBull Phase 10 observability checks. Sourced by tools/verify-all.sh --observability
# (needs check, rec, gw, curl, j, new_id, GW, CA and the stack from tools/stack.sh up).
#
# What it proves, end to end:
#   O1-O3  Prometheus is up, scrapes every service, and has our own trading metrics
#   O4-O5  Grafana is up with its 3 data sources and the LedgerBull dashboard
#   O6     one order through the gateway is ONE trace in Tempo: gateway -> execution ->
#          position (risk check) -> matching engine call
#   O7     a log line in Loki carries that order's trace id (logs <-> traces)
#   O8     alert rules are loaded
#   O9     stopping a service fires ServiceDown, and Alertmanager receives it (~60 s)
#   O10    the gateway's metrics are not on the public HTTPS port

PROM=http://localhost:9090; GRAF=http://localhost:3001; TEMPO=http://localhost:3200; LOKI=http://localhost:3100; AM=http://localhost:9093
export PROM GRAF TEMPO LOKI AM
graf() { command curl -s -u "admin:${GRAFANA_ADMIN_PASSWORD:-}" "$@"; }
promq() { command curl -s --get "$PROM/api/v1/query" --data-urlencode "query=$1"; }
export -f graf promq

echo "   (observability) O1-O5: Prometheus targets, metrics, Grafana..."
check O1 "Prometheus ready" command curl -sf "$PROM/-/ready"
# give a fresh stack time for the first scrapes
for _ in $(seq 24); do
  promq 'count(up{job=~"execution|position|auth|gateway|market-data|signal"} == 1)' | python3 -c 'import json,sys; r=json.load(sys.stdin)["data"]["result"]; sys.exit(0 if r and r[0]["value"][1]=="6" else 1)' 2>/dev/null && break
  sleep 5
done
check O2 "all 6 services scraped (up == 1)" bash -c "command curl -s $PROM/api/v1/targets | python3 -c '
import json,sys
t=json.load(sys.stdin)[\"data\"][\"activeTargets\"]
want={\"execution\",\"position\",\"auth\",\"gateway\",\"market-data\",\"signal\"}
up={x[\"labels\"][\"job\"] for x in t if x[\"health\"]==\"up\"}
print(\"up:\", sorted(up & want), \"down:\", sorted(want - up))
sys.exit(0 if want <= up else 1)'"
# Counters appear on the first order after a restart (the Phase 9 drills restart execution just
# before this), so send one far-away order and allow a few scrapes before checking.
OID3=$(new_id); PX3=$(command curl -s localhost:8081/api/market-data/latest/BTC-USD | j 'print(round(d["price"]*0.95,2))' 2>/dev/null || echo 1)
curl -s -o /dev/null -XPOST localhost:8082/api/execution/orders -H 'Content-Type: application/json' -d "{\"order_id\":\"$OID3\",\"symbol\":\"BTC-USD\",\"side\":\"BUY\",\"type\":\"LIMIT\",\"price\":$PX3,\"quantity\":1}"
curl -s -o /dev/null -XPOST "localhost:8082/api/execution/orders/$OID3/cancel"
# Same for the signal counter: it appears on the first signal asked for after a restart.
curl -s -o /dev/null localhost:8084/api/signals/BTC-USD
for _ in $(seq 12); do
  promq "ledgerbull_orders_total" | python3 -c "import json,sys; sys.exit(0 if json.load(sys.stdin)[\"data\"][\"result\"] else 1)" 2>/dev/null \
    && promq "ledgerbull_signals_total" | python3 -c "import json,sys; sys.exit(0 if json.load(sys.stdin)[\"data\"][\"result\"] else 1)" 2>/dev/null && break
  curl -s -o /dev/null localhost:8084/api/signals/BTC-USD; sleep 5
done
check O3 "trading metrics present" bash -c '
  for q in "ledgerbull_orders_total" "ledgerbull_engine_call_seconds_count" "ledgerbull_breaker_state{application=\"execution-service\"}" \
           "ledgerbull_breaker_state{application=\"api-gateway\"}" "ledgerbull_marketdata_last_tick_age_seconds" "ledgerbull_risk_symbols_killed" \
           "ledgerbull_signals_total" "http_server_requests_seconds_count{application=\"api-gateway\"}"; do
    promq "$q" | python3 -c "import json,sys; sys.exit(0 if json.load(sys.stdin)[\"data\"][\"result\"] else 1)" || { echo "missing: $q"; exit 1; }
  done'
check O4 "Grafana up, 3 data sources healthy" bash -c '
  graf -f "$GRAF/api/health" >/dev/null || { echo "grafana not healthy"; exit 1; }
  for uid in prom loki tempo; do
    body=$(graf "$GRAF/api/datasources/uid/$uid/health")
    s=$(printf "%s" "$body" | python3 -c "import json,sys; print(json.load(sys.stdin).get(\"status\"))" 2>/dev/null)
    [ "$s" = OK ] && continue
    # Some Grafana versions have no server-side health check for Tempo (the button runs in the
    # browser). Then prove Grafana can reach Tempo through its own data source proxy instead.
    if [ "$uid" = tempo ] && [ "$(graf "$GRAF/api/datasources/proxy/uid/tempo/api/echo")" = echo ]; then continue; fi
    echo "$uid: $s ${body:0:120}"; exit 1
  done'
check O5 "LedgerBull dashboard provisioned" bash -c 'graf -f "$GRAF/api/dashboards/uid/ledgerbull-overview" | python3 -c "import json,sys; d=json.load(sys.stdin)[\"dashboard\"]; assert len(d[\"panels\"])>=15, len(d[\"panels\"]); print(d[\"title\"], len(d[\"panels\"]), \"panels\")"'

echo "   (observability) O6-O7: one order = one trace across services, log line has the trace id..."
TID=$(python3 -c 'import secrets; print(secrets.token_hex(16))'); export TID
PXO=$(command curl -s localhost:8081/api/market-data/latest/BTC-USD | j 'print(round(d["price"]*0.95,2))' 2>/dev/null || echo "")
# The Phase 9 drills stop and restart services just before this, and the gateway's breakers and
# Eureka list take a moment to catch up. Wait until an order through the gateway is accepted.
for _ in $(seq 30); do
  OIDW=$(new_id)
  [ "$(gw -o /dev/null -w '%{http_code}' -XPOST "$GW/api/execution/orders" -H 'Content-Type: application/json' \
      -d "{\"order_id\":\"$OIDW\",\"symbol\":\"BTC-USD\",\"side\":\"BUY\",\"type\":\"LIMIT\",\"price\":${PXO:-1},\"quantity\":1}")" = 200 ] \
    && { curl -s -o /dev/null -XPOST "localhost:8082/api/execution/orders/$OIDW/cancel"; break; }
  sleep 2
done
sleep 2  # let execution's 1 s position cache expire, so the risk check really calls position-service
OIDO=$(new_id)
gw -o /dev/null -w "   (observability) O6 order answered HTTP %{http_code}\n" -XPOST "$GW/api/execution/orders" -H 'Content-Type: application/json' \
  -H "traceparent: 00-$TID-$(python3 -c 'import secrets; print(secrets.token_hex(8))')-01" \
  -d "{\"order_id\":\"$OIDO\",\"symbol\":\"BTC-USD\",\"side\":\"BUY\",\"type\":\"LIMIT\",\"price\":${PXO:-1},\"quantity\":1}"
curl -s -o /dev/null -XPOST "localhost:8082/api/execution/orders/$OIDO/cancel"
check O6 "trace in Tempo: gateway -> execution -> position + engine call" bash -c '
  for _ in $(seq 20); do
    command curl -sf -H "Accept: application/json" "$TEMPO/api/traces/$TID" -o /tmp/lb_trace.json && python3 - <<PY && exit 0
import json
d=json.load(open("/tmp/lb_trace.json"))
batches=d.get("batches") or d.get("resourceSpans") or []
services=set(); names=[]
for b in batches:
    for a in b.get("resource",{}).get("attributes",[]):
        if a["key"]=="service.name": services.add(a["value"].get("stringValue"))
    for ss in b.get("scopeSpans") or b.get("instrumentationLibrarySpans") or []:
        names += [s.get("name","") for s in ss.get("spans",[])]
need={"api-gateway","execution-service","position-service"}
engine=any("engine" in n.lower() for n in names)
print("services:", sorted(services), "| engine span:", engine, "| spans:", len(names))
raise SystemExit(0 if need <= services and engine else 1)
PY
    sleep 2
  done; exit 1'
# A rejected order (size over the limit) writes an INFO log line inside its trace.
TID2=$(python3 -c 'import secrets; print(secrets.token_hex(16))'); export TID2
gw -o /dev/null -XPOST "$GW/api/execution/orders" -H 'Content-Type: application/json' \
  -H "traceparent: 00-$TID2-$(python3 -c 'import secrets; print(secrets.token_hex(8))')-01" \
  -d "{\"order_id\":\"$(new_id)\",\"symbol\":\"BTC-USD\",\"side\":\"BUY\",\"type\":\"LIMIT\",\"price\":${PXO:-1},\"quantity\":1001}"
check O7 "log line in Loki carries the trace id" bash -c '
  for _ in $(seq 20); do
    n=$(command curl -s --get "$LOKI/loki/api/v1/query_range" --data-urlencode "query={app=\"ledgerbull\"} | trace_id=\"$TID2\"" \
        --data-urlencode "since=10m" --data-urlencode "limit=20" | python3 -c "
import json,sys
r=json.load(sys.stdin)[\"data\"][\"result\"]
print(sum(len(s[\"values\"]) for s in r), sorted({s[\"stream\"].get(\"service\",\"?\") for s in r}))" 2>/dev/null)
    case "$n" in 0*|"") sleep 3 ;; *) echo "lines, services: $n"; exit 0 ;; esac
  done; echo "no log line with trace_id=$TID2"; exit 1'

echo "   (observability) O8-O10: alert rules, ServiceDown fires when position stops (~60 s)..."
check O8 "alert rules loaded" bash -c "command curl -s $PROM/api/v1/rules | python3 -c '
import json,sys
names={r[\"name\"] for g in json.load(sys.stdin)[\"data\"][\"groups\"] for r in g[\"rules\"]}
want={\"ServiceDown\",\"CircuitBreakerOpen\",\"KillSwitchTripped\",\"HighOrderRejectRate\",\"StaleMarketPrice\",\"EngineSlow\",\"Http5xxErrors\"}
print(sorted(names)); sys.exit(0 if want <= names else 1)'"
tools/stack.sh stop position >/dev/null 2>&1
check O9a "ServiceDown fires for position" bash -c '
  for _ in $(seq 30); do
    promq "ALERTS{alertname=\"ServiceDown\",job=\"position\",alertstate=\"firing\"}" | python3 -c "import json,sys; sys.exit(0 if json.load(sys.stdin)[\"data\"][\"result\"] else 1)" && exit 0
    sleep 3
  done; exit 1'
check O9b "Alertmanager received it" bash -c '
  for _ in $(seq 10); do
    command curl -s "$AM/api/v2/alerts" | python3 -c "import json,sys; sys.exit(0 if any(a[\"labels\"].get(\"alertname\")==\"ServiceDown\" and a[\"labels\"].get(\"job\")==\"position\" for a in json.load(sys.stdin)) else 1)" && exit 0
    sleep 3
  done; exit 1'
tools/stack.sh start position >/dev/null 2>&1
check O9c "position back and scraped again" bash -c '
  for _ in $(seq 40); do
    promq "up{job=\"position\"} == 1" | python3 -c "import json,sys; sys.exit(0 if json.load(sys.stdin)[\"data\"][\"result\"] else 1)" && exit 0
    sleep 3
  done; exit 1'
check O10 "gateway metrics not on the public port" bash -c 'c=$(command curl -s -o /dev/null -w %{http_code} --cacert "$CA" $GW/actuator/prometheus); echo "8080 gave $c"; [ "$c" != 200 ] && [ "$(command curl -s -o /dev/null -w %{http_code} localhost:9080/actuator/prometheus)" = 200 ]'
