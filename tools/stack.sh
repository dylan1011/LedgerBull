#!/usr/bin/env bash
# LedgerBull: start / stop / check the whole stack (Phases 0-7) on Linux or a GitHub Codespace.
# The original scripts/stack-up.sh is gitignored and lives only on the author's Mac; this is the
# committed equivalent for fresh machines.
#
#   tools/stack.sh up        build what is missing, then start everything in order
#   tools/stack.sh status    show which ports answer
#   tools/stack.sh down      stop the apps (keeps Docker volumes)
#   tools/stack.sh logs NAME tail one log (engine, eureka, execution, position, gateway, signal)
#   tools/stack.sh restart-signal   restart only the Python service (picks up STRATEGY_* env)
#
# The strategy runner is OFF by default. To let it trade (paper orders through execution):
#   STRATEGY_ENABLED=true tools/stack.sh restart-signal
# Add STRATEGY_ALLOW_SHORT=true to allow short positions (default is long-only).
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
  if [[ ! -x "$b/matching_engine_server" || "${REBUILD:-0}" == 1 ]]; then
    say "Building matching engine (C++ + gRPC)"
    cmake -S services/matching-engine -B "$b" -DCMAKE_BUILD_TYPE=Release >/dev/null
    cmake --build "$b" -j"$(nproc)"
  fi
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
  say "1/7 Databases + Redis + market-data (Docker)"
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

  say "2/7 Matching engine"
  build_engine
  start_bg engine env LEDGERBULL_ENGINE_LOG_PATH="$ROOT/data/engine-events.log" \
    services/matching-engine/build/matching_engine_server
  wait_port engine 50051 30

  say "3/7 Eureka"
  build_java eureka-server
  start_bg eureka java -jar "$(jar_of eureka-server)"
  wait_port eureka 8761 120

  say "4/7 Execution service"
  build_java execution-service
  start_bg execution java -jar "$(jar_of execution-service)"
  wait_port execution 8082 180

  say "5/7 Position service"
  build_java position-service
  start_bg position java -jar "$(jar_of position-service)"
  wait_port position 8083 180

  say "6/7 API gateway"
  build_java api-gateway
  start_bg gateway java -jar "$(jar_of api-gateway)"
  wait_port gateway 8080 180

  say "7/7 Strategy-signal service + strategy runner (Phases 6-7)"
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
  if [[ -f "$LOGS/signal.pid" ]]; then kill "$(cat "$LOGS/signal.pid")" 2>/dev/null || true; rm -f "$LOGS/signal.pid"; fi
  for _ in $(seq 20); do (echo >/dev/tcp/127.0.0.1/8084) 2>/dev/null || break; sleep 0.5; done
  build_signal
  start_signal
}

status() {
  for pair in timescaledb:5432 execution-postgres:5433 position-postgres:5434 redis:6379 market-data:8081 \
              engine:50051 eureka:8761 execution:8082 position:8083 gateway:8080 signal:8084; do
    local n=${pair%%:*} p=${pair##*:}
    if (echo >"/dev/tcp/127.0.0.1/$p") 2>/dev/null; then ok "$n :$p"; else bad "$n :$p"; fi
  done
}

down() {
  for n in signal gateway position execution eureka engine; do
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
  *) echo "usage: tools/stack.sh up|status|down|logs NAME|restart-signal"; exit 2 ;;
esac
