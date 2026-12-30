#!/usr/bin/env bash
# LedgerBull Phase 12: restore a backup made by tools/backup.sh into the dev stack.
#
#   tools/restore.sh backups/<time> --yes     restore that backup
#   tools/restore.sh latest --yes             restore the newest backup
#
# Steps: check every checksum first (nothing is touched if one is wrong), stop the apps,
# restore the three databases (pg_restore --clean, so rows made after the backup are gone),
# put the engine event log back, then start the stack. The engine replays its log, so the
# order book is the one from backup time. Run tools/chaos.sh check afterwards to confirm
# orders, trade records, positions and the book all agree.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
ok()  { printf '  \033[32mOK\033[0m   %s\n' "$*"; }
bad() { printf '  \033[31mFAIL\033[0m %s\n' "$*" >&2; }

DIR=${1:-}
[[ $DIR == latest ]] && DIR=$(ls -1d backups/*/ 2>/dev/null | sed 's#/$##' | sort | tail -1)
if [[ -z $DIR || ! -d $DIR || ${2:-} != --yes ]]; then
  echo "usage: tools/restore.sh backups/<time>|latest --yes   (this replaces the current dev trading data)"
  exit 2
fi

(cd "$DIR" && sha256sum --quiet -c SHA256SUMS) || { bad "checksum mismatch in $DIR; nothing was changed"; exit 1; }
ok "checksums match ($DIR)"

tools/stack.sh down >/dev/null 2>&1 || true
ok "apps stopped"
(cd infra && docker compose up -d postgres position-postgres >/dev/null)
for c in ledgerbull-postgres ledgerbull-position-postgres; do
  for _ in $(seq 60); do docker exec "$c" pg_isready -U ledgerbull >/dev/null 2>&1 && break; sleep 1; done
done

restore() { # container db
  docker exec "$1" psql -q -U ledgerbull -d postgres -tAc "select 1 from pg_database where datname='$2'" | grep -q 1 \
    || docker exec "$1" psql -q -U ledgerbull -d postgres -c "create database $2" >/dev/null
  docker exec -i "$1" pg_restore -U ledgerbull -d "$2" --clean --if-exists --no-owner --single-transaction < "$DIR/$2.dump"
  ok "$2 restored"
}
restore ledgerbull-postgres ledgerbull_execution
restore ledgerbull-postgres ledgerbull_auth
restore ledgerbull-position-postgres ledgerbull_position

mkdir -p data
cp "$DIR/engine-events.log" data/engine-events.log
ok "engine event log restored ($(wc -l < data/engine-events.log) lines)"

tools/stack.sh up
ok "restore of $DIR finished; check it with: tools/chaos.sh check"
