# shellcheck shell=bash
# Phase 12 backup and restore drill. Sourced by tools/verify-all.sh --backup (uses its helpers:
# check, rec, curl wrapper with the internal token, j, new_id, PX). Takes about 4-6 minutes,
# most of it the stack starting again after the restore.
#
#   B1  a resting order A exists before the backup
#   B2  tools/backup.sh writes 3 dumps, the engine log and checksums
#   B3  a backup with one changed byte is refused, and nothing is touched
#   B4  tools/restore.sh restores the backup and the stack comes back
#   B5  order A is back (same status), order B (placed after the backup) is gone
#   B6  order A is on the engine book again (rebuilt from the restored event log)
#   B7  safety checks pass: orders, trade records, positions and the book agree
#   B8  backups/ is private (mode 700) and gitignored

if [[ -z $PX ]]; then
  rec "B* backup drill" SKIP "no live price"
  return 0
fi
b_json()   { echo "{\"order_id\":\"$1\",\"symbol\":\"BTC-USD\",\"side\":\"BUY\",\"type\":\"LIMIT\",\"price\":$PX,\"quantity\":1}"; }
b_place()  { curl -s -o /dev/null -w '%{http_code}' -XPOST localhost:8082/api/execution/orders -H 'Content-Type: application/json' -d "$(b_json "$1")"; }
b_status() { curl -s "localhost:8082/api/execution/orders/$1" | j 'print(d["status"])' 2>/dev/null; }
b_code()   { curl -s -o /dev/null -w '%{http_code}' "localhost:8082/api/execution/orders/$1"; }
b_on_book(){ curl -s localhost:8082/api/execution/book/BTC-USD | python3 -c "import json,sys; d=json.load(sys.stdin); assert any(abs(l['price']-$PX)<0.005 for l in d['bids']), d"; }
b_wait()   { local s=$1; shift; for _ in $(seq "$s"); do "$@" >/dev/null 2>&1 && return 0; sleep 1; done; "$@"; }
export PX
export -f b_json b_place b_status b_code b_on_book b_wait j

echo "   (backup) B1-B3: order A, backup, tampered backup refused..."
BA=$(new_id)
check B1 "resting order A placed" bash -c "[ \"\$(b_place $BA)\" = 200 ]"
BA_STATUS=$(b_status "$BA")
tools/backup.sh >/tmp/lb_backup.out 2>&1; BDIR=$(tail -1 /tmp/lb_backup.out)
check B2 "backup written with checksums" bash -c "test -s '$BDIR/ledgerbull_execution.dump' -a -s '$BDIR/ledgerbull_position.dump' -a -s '$BDIR/ledgerbull_auth.dump' -a -f '$BDIR/engine-events.log' && (cd '$BDIR' && sha256sum --quiet -c SHA256SUMS)"
BB=$(new_id)
b_place "$BB" >/dev/null
BTMP=$(mktemp -d backups/.tamper.XXXX)
cp -a "$BDIR"/. "$BTMP"/ && printf 'x' >> "$BTMP/engine-events.log"
check B3 "changed backup refused, order B untouched" bash -c "! tools/restore.sh '$BTMP' --yes >/dev/null 2>&1 && [ \"\$(b_code $BB)\" = 200 ]"
rm -rf -- "$BTMP"

echo "   (backup) B4-B7: restore (the stack restarts, a few minutes)..."
check B4 "restore finished, stack back up" bash -c "tools/restore.sh '$BDIR' --yes >/tmp/lb_restore.out 2>&1 && (echo >/dev/tcp/127.0.0.1/8080)"
check B5 "order A back ($BA_STATUS), order B gone (404)" bash -c "b_wait 60 bash -c '[ \"\$(b_status $BA)\" = \"$BA_STATUS\" ]' && [ \"\$(b_code $BB)\" = 404 ]"
check B6 "order A on the engine book again" b_wait 60 b_on_book
check B7 "safety checks pass after restore" bash -c 'tools/chaos.sh check --settle 60 > /tmp/lb_restore_check.out 2>&1; ! grep -E "^  I[0-9].*FAIL" /tmp/lb_restore_check.out && grep -qE "^  I1 .*PASS" /tmp/lb_restore_check.out'
check B8 "backups/ private and gitignored" bash -c '[ "$(stat -c %a backups)" = 700 ] && git check-ignore -q backups/x'
curl -s -XPOST "localhost:8082/api/execution/orders/$BA/cancel" >/dev/null
