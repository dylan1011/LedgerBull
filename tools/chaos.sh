#!/usr/bin/env bash
# LedgerBull Phase 11: chaos and load testing. Needs the stack (tools/stack.sh up) and chaos
# mode (tools/stack.sh chaos on). Loads the dev secrets from certs/dev-secrets.env into this
# process only; nothing is printed or written to disk.
#
#   tools/chaos.sh status | faults | fault NAME [--seconds N] | clear | probe
#   tools/chaos.sh load [smoke|load|chaos]
#   tools/chaos.sh check [--save F] [--since F] [--settle N]
#   tools/chaos.sh run [--minutes 5] [--seed 42] [--rate 5] [--safe]
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
[[ -f certs/dev-secrets.env ]] || { echo "certs/dev-secrets.env missing: run tools/stack.sh up first"; exit 2; }
set -a
# shellcheck disable=SC1091
source certs/dev-secrets.env
set +a
exec python3 tools/chaos/chaos.py "$@"
