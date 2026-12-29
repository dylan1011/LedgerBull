#!/usr/bin/env bash
# Phase 9: keep one process running. If it exits or crashes, start it again with backoff
# (1s, 2s, 4s ... max 10s; back to 1s after 30s of healthy uptime).
# TERM/INT to this script is passed to the child (graceful stop) and then the script exits.
#
#   tools/supervise.sh NAME COMMAND [ARGS...]
#   SUPERVISE_COUNT_FILE=logs/engine.restarts  (optional) restart counter for checks
set -u
name=$1; shift
child=0; stopping=0; delay=1; restarts=0
count_file=${SUPERVISE_COUNT_FILE:-}
[[ -n $count_file ]] && echo 0 > "$count_file"

stop() {
  stopping=1
  if [[ $child -gt 0 ]]; then kill -TERM "$child" 2>/dev/null; fi
}
trap stop TERM INT

while true; do
  started=$(date +%s)
  "$@" &
  child=$!
  code=0
  # `wait` returns early when a trap fires; keep waiting until the child is really gone.
  while kill -0 "$child" 2>/dev/null; do wait "$child"; code=$?; done
  child=0
  if [[ $stopping == 1 ]]; then echo "[supervise] $name stopped"; exit 0; fi
  up=$(( $(date +%s) - started ))
  (( up > 30 )) && delay=1
  restarts=$((restarts + 1))
  [[ -n $count_file ]] && echo "$restarts" > "$count_file"
  echo "[supervise] $name exited (code $code) after ${up}s; restart #$restarts in ${delay}s"
  sleep "$delay" & wait $!
  if [[ $stopping == 1 ]]; then echo "[supervise] $name stopped"; exit 0; fi
  delay=$(( delay * 2 > 10 ? 10 : delay * 2 ))
done
