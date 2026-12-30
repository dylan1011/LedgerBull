#!/usr/bin/env bash
# LedgerBull Phase 12: run the whole system as containers (deploy/docker-compose.yml).
#
#   tools/deploy.sh build     build all images (engine, 6 Java services, signal service)
#   tools/deploy.sh up        build if needed, start, and wait until every container is healthy
#   tools/deploy.sh status    container health
#   tools/deploy.sh logs NAME follow one container's logs (engine, execution, gateway, ...)
#   tools/deploy.sh verify    end-to-end checks D1-D9 against the running containers
#   tools/deploy.sh down      stop and remove the containers (data volumes are kept)
#   tools/deploy.sh wipe --yes  also delete the deploy data volumes
#
# The dev stack (tools/stack.sh) uses the same ports, so stop it first: tools/stack.sh down.
# Both at once also do not fit in a 8 GB Codespace.
# Secrets: certs/dev-secrets.env (gitignored), made by tools/gen-dev-certs.sh. Nothing secret is
# passed on the command line or written to the compose file.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
COMPOSE=(docker compose -f deploy/docker-compose.yml)

say() { printf '\033[1m%s\033[0m\n' "$*"; }
ok()  { printf '  \033[32mOK\033[0m   %s\n' "$*"; }
bad() { printf '  \033[31mFAIL\033[0m %s\n' "$*"; }

load_env() {
  tools/gen-dev-certs.sh >/dev/null
  set -a
  # shellcheck disable=SC1091
  source certs/dev-secrets.env
  set +a
  # Containers that read a private key (mode 600) run as the user who owns certs/.
  LB_UID=$(stat -c %u certs/engine.key); LB_GID=$(stat -c %g certs/engine.key)
  export LB_UID LB_GID
}

wait_healthy() { # seconds
  local secs=${1:-420} total
  total=$("${COMPOSE[@]}" config --services | wc -l)
  for ((t = 0; t < secs; t += 5)); do
    local healthy
    healthy=$("${COMPOSE[@]}" ps --format '{{.Health}}' | grep -c '^healthy$' || true)
    printf '\r  %d/%d healthy (%ds)' "$healthy" "$total" "$t"
    if [[ $healthy -eq $total ]]; then echo; ok "all $total containers healthy"; return 0; fi
    sleep 5
  done
  echo; bad "not healthy after ${secs}s:"; "${COMPOSE[@]}" ps; return 1
}

verify() {
  local pass=0 fail=0 CA=certs/ca.crt GW=https://localhost:8080 token px id
  d() { local idn=$1 name=$2; shift 2
        if "$@" >/tmp/lb_deploy.out 2>&1; then ok "$idn $name"; pass=$((pass+1))
        else bad "$idn $name: $(tail -c 160 /tmp/lb_deploy.out | tr '\n' ' ')"; fail=$((fail+1)); fi; }
  j() { python3 -c "import json,sys; d=json.load(sys.stdin); $1"; }
  gw() { curl -s --cacert "$CA" -H "Authorization: Bearer $token" "$@"; }
  say "Container stack checks"
  if [[ -z $("${COMPOSE[@]}" ps -q) ]]; then bad "the container stack is not running (tools/deploy.sh up)"; return 1; fi
  local want
  want=$("${COMPOSE[@]}" config --services | wc -l)
  d D1 "all $want containers running and healthy" bash -c "[ \"\$(${COMPOSE[*]} ps --format '{{.Health}}' | grep -c '^healthy\$')\" = $want ]"
  d D2 "only the gateway is published, on 127.0.0.1" bash -c "${COMPOSE[*]} ps --format json | python3 -c '
import json, sys
text = sys.stdin.read().strip()
rows = json.loads(text) if text.startswith(\"[\") else [json.loads(l) for l in text.splitlines() if l.strip()]
pub = sorted({(p[\"URL\"], p[\"PublishedPort\"], r[\"Service\"]) for r in rows for p in (r.get(\"Publishers\") or []) if p.get(\"PublishedPort\")})
print(pub)
assert pub == [(\"127.0.0.1\", 8080, \"gateway\"), (\"127.0.0.1\", 9080, \"gateway\")], pub
'"
  d D3 "no container runs as root" bash -c "ids=\$(${COMPOSE[*]} ps -q engine eureka market-data execution position auth signal gateway); [ \$(echo \"\$ids\" | grep -c .) = 8 ] || { echo 'not all 8 app containers are running'; exit 1; }; for c in \$ids; do [ \"\$(docker exec \$c id -u)\" != 0 ] || { echo \$c; exit 1; }; done"
  token=$(curl -s --cacert "$CA" -XPOST "$GW/api/auth/login" -H 'Content-Type: application/json' \
    -d "{\"username\":\"${LEDGERBULL_ADMIN_USERNAME:-admin}\",\"password\":\"${LEDGERBULL_ADMIN_PASSWORD:-}\"}" | j 'print(d["access_token"])' 2>/dev/null || true)
  d D4 "sign in over HTTPS" test -n "$token"
  d D5 "API needs a token" bash -c "[ \"\$(curl -s -o /dev/null -w %{http_code} --cacert $CA $GW/api/positions)\" = 401 ]"
  px=""
  for _ in $(seq 60); do
    px=$(gw "$GW/api/market-data/latest/BTC-USD" | j 'print(round(d["price"]*0.95,2))' 2>/dev/null) && [[ -n $px ]] && break; sleep 2
  done
  d D6 "live price through gateway -> market-data" test -n "$px"
  id="$(date +%s%3N)$((RANDOM % 90 + 10))"
  d D7 "order through gateway -> execution -> engine (mTLS) rests" bash -c "[ \"\$(curl -s -o /dev/null -w %{http_code} --cacert $CA -H 'Authorization: Bearer $token' -XPOST $GW/api/execution/orders -H 'Content-Type: application/json' -d '{\"order_id\":\"$id\",\"symbol\":\"BTC-USD\",\"side\":\"BUY\",\"type\":\"LIMIT\",\"price\":${px:-1},\"quantity\":1}')\" = 200 ]"
  gw -o /dev/null -XPOST "$GW/api/execution/orders/$id/cancel"
  d D8 "order cancelled" bash -c "for _ in \$(seq 15); do curl -s --cacert $CA -H 'Authorization: Bearer $token' $GW/api/execution/orders/$id | grep -q '\"CANCELLED\"' && exit 0; sleep 1; done; exit 1"
  # The gateway learns new backends from Eureka about every 30 s, so a just-started service can take a moment.
  d D9 "positions and risk answer" bash -c "for _ in \$(seq 30); do c=\$(curl -s -o /dev/null -w %{http_code} --cacert $CA -H 'Authorization: Bearer $token' $GW/api/positions); [ \"\$c\" = 200 ] && exit 0; sleep 3; done; echo \"last HTTP \$c\"; exit 1"
  echo "PASS $pass  FAIL $fail"
  [[ $fail == 0 ]]
}

# Builds images one at a time and clears Docker's build cache after each, so a first build fits
# on a small disk (a Codespace has 32 GB). Building all 8 at once needs about 12 GB of cache.
APP_SERVICES=(engine eureka market-data execution position auth signal gateway)
build_images() { # [--all]
  local svc img
  for svc in "${APP_SERVICES[@]}"; do
    # The image name of this one service (config --images also lists its dependencies).
    img=$("${COMPOSE[@]}" config --format json | python3 -c 'import json,sys; print(json.load(sys.stdin)["services"][sys.argv[1]]["image"])' "$svc")
    if [[ ${1:-} != --all ]] && docker image inspect "$img" >/dev/null 2>&1; then ok "$svc image present ($img)"; continue; fi
    local free_gb
    free_gb=$(df -Pk "$(docker info -f '{{.DockerRootDir}}' 2>/dev/null || echo /)" | awk 'NR==2 {print int($4/1048576)}')
    if [[ ${free_gb:-0} -lt 3 ]]; then
      bad "only ${free_gb} GB free on disk; building $svc needs about 3 GB."
      echo "  Free space: docker builder prune -af && docker image prune -f"; exit 1
    fi
    say "Building $svc"
    "${COMPOSE[@]}" build "$svc"
    docker builder prune -af >/dev/null 2>&1 || true
    ok "$svc image built"
  done
}
build_missing() { build_images; }

case ${1:-} in
  build) load_env; build_images --all ;;
  up)
    load_env
    if (echo >/dev/tcp/127.0.0.1/8080) 2>/dev/null && ! "${COMPOSE[@]}" ps -q gateway | grep -q .; then
      bad "port 8080 is in use (dev stack?). Run tools/stack.sh down first."; exit 1
    fi
    build_missing
    say "Starting the container stack"
    "${COMPOSE[@]}" up -d
    wait_healthy 600
    say "Ready: https://localhost:8080 (trust certs/ca.crt). Sign in as admin, password in certs/dev-secrets.env" ;;
  status) load_env; "${COMPOSE[@]}" ps ;;
  logs) load_env; "${COMPOSE[@]}" logs -f --tail=200 "${2:?name: engine eureka market-data execution position auth signal gateway ...}" ;;
  down) load_env; "${COMPOSE[@]}" down; ok "containers stopped (volumes kept)" ;;
  wipe)
    [[ ${2:-} == --yes ]] || { echo "this deletes the deploy data volumes; run: tools/deploy.sh wipe --yes"; exit 1; }
    load_env; "${COMPOSE[@]}" down -v; ok "containers and deploy volumes removed" ;;
  verify) load_env; verify ;;
  *) sed -n '2,14p' "$0"; exit 1 ;;
esac
