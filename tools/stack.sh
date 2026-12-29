#!/usr/bin/env bash
# LedgerBull: start / stop / check the whole stack (Phases 0-9) on Linux or a GitHub Codespace.
# The original scripts/stack-up.sh is gitignored and lives only on the author's Mac; this is the
# committed equivalent for fresh machines.
#
#   tools/stack.sh up        build what is missing, then start everything in order
#   tools/stack.sh status    show which ports answer
#   tools/stack.sh down      stop the apps (keeps Docker volumes)
#   tools/stack.sh logs NAME tail one log (engine, eureka, execution, position, auth, gateway, signal)
#   tools/stack.sh restart-signal   restart only the Python service (picks up STRATEGY_* env)
#   tools/stack.sh stop NAME | start NAME   failure drills (engine eureka execution position auth gateway signal)
#   tools/stack.sh crash-engine             kill -9 the engine; the supervisor restarts it
#
# The strategy runner is OFF by default. To let it trade (paper orders through execution):
#   STRATEGY_ENABLED=true tools/stack.sh restart-signal
# Add STRATEGY_ALLOW_SHORT=true to allow short positions (default is long-only).
#
# Phase 8: certs and dev secrets are made by tools/gen-dev-certs.sh into certs/ (gitignored)
# and loaded here. Engine <-> execution uses mTLS, the gateway serves HTTPS on 8080, every
# /api call needs a JWT at the gateway, and backends need the internal service token.
# Sign in:  curl --cacert certs/ca.crt https://localhost:8080/api/auth/login \
#             -H 'Content-Type: application/json' -d '{"username":"admin","password":"<see certs/dev-secrets.env>"}'
#
# Startup order matters (docs/PROJECT.md §13): databases -> engine -> execution -> position.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
LOGS="$ROOT/logs"
mkdir -p "$LOGS" "$ROOT/data"
cd "$ROOT"

say()  { printf '\033[1m%s\033[0m\n' "$*"; }
ok()   { printf '  \033[32mOK\033[0m   %s\n' "$*"; }
bad()  { printf '  \033[31mFAIL\033[0m %s\n' "$*"; }

wait_port() { # name port seconds
  local name=$1 port=$2 secs=${3:-90}
  for _ in $(seq "$secs"); do
    if (echo >"/dev/tcp/127.0.0.1/$port") 2>/dev/null; then ok "$name listening on $port"; return 0; fi
    sleep 1
  done
  bad "$name did not open port $port in ${secs}s (see logs/$name.log)"; return 1
}

start_bg() { # name logfile command...
  local name=$1; shift
  if [[ -f "$LOGS/$name.pid" ]] && kill -0 "$(cat "$LOGS/$name.pid")" 2>/dev/null; then
    ok "$name already running (pid $(cat "$LOGS/$name.pid"))"; return 0
  fi
  nohup "$@" >"$LOGS/$name.log" 2>&1 &
  echo $! >"$LOGS/$name.pid"
}

jar_of() { ls "services/$1/target/"*.jar 2>/dev/null | grep -v plain | head -1; }

build_java() {
  local svc=$1 jar
  jar=$(jar_of "$svc")
  # Rebuild when there is no jar, when asked, or when any source file is newer than the jar
  # (otherwise new code, like a Phase 7 patch, would run on an old jar).
  if [[ -z "$jar" || "${REBUILD:-0}" == 1 || -n "$(find "services/$svc/src" "services/$svc/pom.xml" -newer "$jar" -print -quit)" ]]; then
    say "Building $svc (first time takes a few minutes)"
    mvn -B -ntp -q -DskipTests -f "services/$svc/pom.xml" package
  fi
}

build_engine() {
  local b=services/matching-engine/build
  # Always run the build: CMake only recompiles what changed, so this is fast when up to date
  # and never leaves an old binary running after a code change.
  say "Building matching engine (C++ + gRPC, incremental)"
  cmake -S services/matching-engine -B "$b" -DCMAKE_BUILD_TYPE=Release >/dev/null
  cmake --build "$b" -j"$(nproc)" >/dev/null
}

load_secrets() {
  tools/gen-dev-certs.sh >/dev/null
  set -a
  # shellcheck disable=SC1091
  source "$ROOT/certs/dev-secrets.env"
  set +a
  export GATEWAY_KEYSTORE="file:$ROOT/certs/gateway.p12"
  export ENGINE_TLS_ENABLED=true ENGINE_TLS_CA="$ROOT/certs/ca.crt" \
         ENGINE_TLS_CLIENT_CERT="$ROOT/certs/execution-client.crt" ENGINE_TLS_CLIENT_KEY="$ROOT/certs/execution-client.key"
}

wait_https() { # name url seconds
  local name=$1 url=$2 secs=${3:-180}
  for _ in $(seq "$secs"); do
    if curl -s -o /dev/null --cacert "$ROOT/certs/ca.crt" "$url"; then ok "$name answering on $url"; return 0; fi
    sleep 1
  done
  bad "$name did not answer on $url in ${secs}s (see logs/$name.log)"; return 1
}

build_signal() {
  local d=services/strategy-signal-service
  if [[ ! -x "$d/venv/bin/uvicorn" ]]; then
    say "Installing strategy-signal-service Python deps"
    python3 -m venv "$d/venv"
    "$d/venv/bin/pip" install -q -r "$d/requirements.txt" -r "$d/requirements-dev.txt"
  fi
}

up() {
  load_secrets
  say "1/8 Databases + Redis + market-data (Docker)"
  (cd infra && docker compose up -d --build)
  wait_port timescaledb 5432 120; wait_port execution-postgres 5433 120; wait_port position-postgres 5434 120
  wait_port redis 6379 60
  # market_ticks is not created by the service (Hibernate only validates), so load the schema.
  # The file uses IF NOT EXISTS everywhere, so running it on every start is safe.
  for _ in $(seq 30); do docker exec ledgerbull-timescaledb pg_isready -U ledgerbull -d ledgerbull >/dev/null 2>&1 && break; sleep 2; done
  docker exec -i ledgerbull-timescaledb psql -q -U ledgerbull -d ledgerbull -v ON_ERROR_STOP=1 \
    < services/market-data-service/src/main/resources/db/schema.sql >/dev/null && ok "market_ticks schema loaded"
  docker restart ledgerbull-market-data-service >/dev/null
  wait_port market-data 8081 240
  # Phase 8: auth-service has its own database on the execution Postgres server.
  docker exec ledgerbull-postgres psql -U ledgerbull -d postgres -tAc \
    "select 1 from pg_database where datname='ledgerbull_auth'" | grep -q 1 \
    || docker exec ledgerbull-postgres psql -q -U ledgerbull -d postgres -c "create database ledgerbull_auth" \
    && ok "database ledgerbull_auth ready"

  say "2/8 Matching engine (mTLS)"
  build_engine
  start_one engine

  say "3/8 Eureka"
  build_java eureka-server
  start_one eureka

  say "4/8 Execution service"
  build_java execution-service
  start_one execution

  say "5/8 Position service"
  build_java position-service
  start_one position

  say "6/8 Auth service (users, JWT)"
  build_java auth-service
  start_one auth

  say "7/8 API gateway (HTTPS, JWT, rate limits)"
  build_java api-gateway
  start_one gateway

  say "8/8 Strategy-signal service + strategy runner (Phases 6-7)"
  build_signal
  start_signal

  say "Stack is up. Signals need about 60 minutes of live data before they show OK."
}

start_signal() {
  start_bg signal env -C services/strategy-signal-service venv/bin/uvicorn app.main:app_factory \
    --factory --host 0.0.0.0 --port 8084
  wait_port signal 8084 60
  say "Strategy runner: STRATEGY_ENABLED=${STRATEGY_ENABLED:-false} STRATEGY_ALLOW_SHORT=${STRATEGY_ALLOW_SHORT:-false}"
}

restart_signal() {
  load_secrets
  if [[ -f "$LOGS/signal.pid" ]]; then kill "$(cat "$LOGS/signal.pid")" 2>/dev/null || true; rm -f "$LOGS/signal.pid"; fi
  for _ in $(seq 20); do (echo >/dev/tcp/127.0.0.1/8084) 2>/dev/null || break; sleep 0.5; done
  build_signal
  start_signal
}

status() {
  for pair in timescaledb:5432 execution-postgres:5433 position-postgres:5434 redis:6379 market-data:8081 \
              engine:50051 eureka:8761 execution:8082 position:8083 auth:8085 gateway:8080 signal:8084; do
    local n=${pair%%:*} p=${pair##*:}
    if (echo >"/dev/tcp/127.0.0.1/$p") 2>/dev/null; then ok "$n :$p"; else bad "$n :$p"; fi
  done
}

# Phase 9: start one process (used by `up` and by `start NAME` in failure drills).
# The engine runs under tools/supervise.sh, so if it crashes it is started again and replays
# its event log; `stop engine` stops the supervisor too (a real outage).
start_one() {
  case $1 in
    engine)
      start_bg engine env SUPERVISE_COUNT_FILE="$LOGS/engine.restarts" tools/supervise.sh engine \
        env LEDGERBULL_ENGINE_LOG_PATH="$ROOT/data/engine-events.log" \
        LEDGERBULL_ENGINE_TLS_CERT="$ROOT/certs/engine.crt" LEDGERBULL_ENGINE_TLS_KEY="$ROOT/certs/engine.key" \
        LEDGERBULL_ENGINE_TLS_CA="$ROOT/certs/ca.crt" \
        services/matching-engine/build/matching_engine_server
      wait_port engine 50051 30 ;;
    eureka) start_bg eureka java -jar "$(jar_of eureka-server)"; wait_port eureka 8761 120 ;;
    execution) start_bg execution java -jar "$(jar_of execution-service)"; wait_port execution 8082 180 ;;
    position) start_bg position java -jar "$(jar_of position-service)"; wait_port position 8083 180 ;;
    auth) start_bg auth java -jar "$(jar_of auth-service)"; wait_port auth 8085 180 ;;
    gateway) start_bg gateway java -jar "$(jar_of api-gateway)"; wait_https gateway https://localhost:8080/api/auth/login 180 ;;
    signal) start_signal ;;
    *) bad "unknown service $1"; return 2 ;;
  esac
}

port_of() {
  case $1 in engine) echo 50051 ;; eureka) echo 8761 ;; execution) echo 8082 ;; position) echo 8083 ;;
    auth) echo 8085 ;; gateway) echo 8080 ;; signal) echo 8084 ;; *) echo 0 ;; esac
}

stop_one() {
  local n=$1 port
  port=$(port_of "$n")
  if [[ -f "$LOGS/$n.pid" ]]; then kill "$(cat "$LOGS/$n.pid")" 2>/dev/null || true; rm -f "$LOGS/$n.pid"; fi
  for _ in $(seq 60); do (echo >/dev/tcp/127.0.0.1/"$port") 2>/dev/null || { ok "stopped $n"; return 0; }; sleep 0.5; done
  bad "$n still listening on $port"; return 1
}

down() {
  for n in signal gateway auth position execution eureka engine; do
    if [[ -f "$LOGS/$n.pid" ]]; then kill "$(cat "$LOGS/$n.pid")" 2>/dev/null || true; rm -f "$LOGS/$n.pid"; ok "stopped $n"; fi
  done
  (cd infra && docker compose stop) && ok "docker services stopped (volumes kept)"
}

case "${1:-}" in
  up) up ;;
  status) status ;;
  down) down ;;
  logs) tail -n 80 -f "$LOGS/${2:?name}.log" ;;
  restart-signal) restart_signal ;;
  # Phase 9 failure drills:
  stop) load_secrets; stop_one "${2:?name}" ;;
  start) load_secrets; start_one "${2:?name}" ;;
  crash-engine) pkill -9 -f '^services/matching-engine/build/matching_engine_server' && ok "engine killed (-9); supervisor restarts it" ;;
  *) echo "usage: tools/stack.sh up|status|down|logs NAME|restart-signal|stop NAME|start NAME|crash-engine"; exit 2 ;;
esac
