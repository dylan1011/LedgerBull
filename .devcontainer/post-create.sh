#!/usr/bin/env bash
# One-time setup for a GitHub Codespace: C++ toolchain + gRPC for the matching engine,
# and CLI clients used by tools/verify-all.sh.
set -euo pipefail
sudo apt-get update
sudo apt-get install -y --no-install-recommends \
  build-essential cmake pkg-config \
  libgrpc++-dev libprotobuf-dev protobuf-compiler protobuf-compiler-grpc \
  redis-tools postgresql-client
chmod +x tools/*.sh
echo "Codespace ready. Next: tools/stack.sh up"
