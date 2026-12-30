#!/usr/bin/env bash
# LedgerBull Phase 12: back up the trading state of the dev stack (tools/stack.sh).
#
#   tools/backup.sh                 make a backup in backups/<UTC time>/
#   tools/backup.sh list            list backups (newest last)
#   LB_BACKUP_KEEP=7 tools/backup.sh   how many backups to keep (default 7, older ones are deleted)
#
# What is saved, and why together:
#   ledgerbull_execution  orders and trade records            (pg_dump custom format)
#   ledgerbull_auth       users                               (pg_dump custom format)
#   ledgerbull_position   positions, ingested trades, risk    (pg_dump custom format)
#   engine-events.log     the matching engine's event log; it rebuilds the order book on start
#   SHA256SUMS            checksums, checked by tools/restore.sh before anything is touched
# Market prices (TimescaleDB) are not saved: they are re-read from the public price feed.
#
# The order book lives in the engine log and the orders live in Postgres, so the gateway is
# stopped for the few seconds the backup takes. No new orders arrive while it runs, so the two
# always agree. (The strategy runner calls execution directly; it is off by default.)
# backups/ is gitignored. Dumps hold user password hashes: keep them private.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
KEEP=${LB_BACKUP_KEEP:-7}
ok()  { printf '  \033[32mOK\033[0m   %s\n' "$*"; }
bad() { printf '  \033[31mFAIL\033[0m %s\n' "$*" >&2; }

if [[ ${1:-} == list ]]; then
  ls -1d backups/*/ 2>/dev/null | sed 's#/$##' || echo "no backups yet"; exit 0
fi

for c in ledgerbull-postgres ledgerbull-position-postgres; do
  docker inspect -f '{{.State.Running}}' "$c" 2>/dev/null | grep -q true || { bad "$c is not running (tools/stack.sh up)"; exit 1; }
done

DIR="backups/$(date -u +%Y%m%dT%H%M%SZ)"
umask 077
mkdir -p "$DIR"
chmod 700 backups

gateway_was_up=0
if (echo >/dev/tcp/127.0.0.1/8080) 2>/dev/null; then
  gateway_was_up=1
  tools/stack.sh stop gateway >/dev/null 2>&1 && ok "gateway paused (no new orders during the backup)"
fi
restart_gateway() { [[ $gateway_was_up == 1 ]] && tools/stack.sh start gateway >/dev/null 2>&1 && ok "gateway started again"; return 0; }
trap restart_gateway EXIT

dump() { # container db
  docker exec "$1" pg_dump -U ledgerbull -d "$2" -Fc > "$DIR/$2.dump"
  ok "$2 ($(du -h "$DIR/$2.dump" | cut -f1))"
}
dump ledgerbull-postgres ledgerbull_execution
dump ledgerbull-postgres ledgerbull_auth
dump ledgerbull-position-postgres ledgerbull_position
if [[ -f data/engine-events.log ]]; then
  cp data/engine-events.log "$DIR/engine-events.log"
else
  : > "$DIR/engine-events.log"
fi
ok "engine event log ($(wc -l < "$DIR/engine-events.log") lines)"

{
  echo "created_utc=$(date -u +%FT%TZ)"
  echo "git_commit=$(git rev-parse --short HEAD 2>/dev/null || echo unknown)"
  echo "orders=$(docker exec ledgerbull-postgres psql -U ledgerbull -d ledgerbull_execution -tAc 'select count(*) from orders' | tr -d ' ')"
} > "$DIR/MANIFEST"
(cd "$DIR" && sha256sum ./*.dump engine-events.log MANIFEST > SHA256SUMS)
ok "checksums written"

trap - EXIT
restart_gateway

# Retention: keep the newest $KEEP backups.
mapfile -t all < <(ls -1d backups/*/ 2>/dev/null | sed 's#/$##' | sort)
if (( ${#all[@]} > KEEP )); then
  for old in "${all[@]:0:${#all[@]}-KEEP}"; do rm -rf -- "$old" && ok "removed old backup $old"; done
fi
echo "$DIR"
