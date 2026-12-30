# LedgerBull matching engine (C++17 + gRPC). Build context: services/matching-engine.
# Phase 12: built from Debian's gRPC/protobuf packages (CMakeLists falls back to pkg-config).

# --- Build stage ---
FROM debian:bookworm-slim AS build
RUN apt-get update \
 && apt-get install -y --no-install-recommends build-essential cmake pkg-config \
      libgrpc++-dev libprotobuf-dev protobuf-compiler protobuf-compiler-grpc \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /src
COPY CMakeLists.txt ./
COPY include ./include
COPY src ./src
COPY proto ./proto
COPY demo ./demo
COPY tests ./tests
RUN cmake -S . -B build -DCMAKE_BUILD_TYPE=Release \
 && cmake --build build -j"$(nproc)" --target matching_engine_server
# Collect the shared libraries the server needs (gRPC, protobuf, abseil, ...), except glibc's own.
RUN mkdir -p /out/lib \
 && ldd build/matching_engine_server | awk '/=> \// {print $3}' \
    | grep -vE '/(libc|libm|libpthread|libdl|librt|ld-linux[^/]*)\.so' \
    | xargs -r -I{} cp -L {} /out/lib/

# --- Runtime stage ---
FROM debian:bookworm-slim
RUN apt-get update && apt-get upgrade -y --no-install-recommends \
 && apt-get install -y --no-install-recommends ca-certificates \
 && rm -rf /var/lib/apt/lists/*
COPY --from=build /out/lib/ /usr/local/lib/ledgerbull/
COPY --from=build /src/build/matching_engine_server /usr/local/bin/matching_engine_server
ENV LD_LIBRARY_PATH=/usr/local/lib/ledgerbull \
    LEDGERBULL_ENGINE_LOG_PATH=/data/engine-events.log
# Non-root, and the event log (the engine's source of truth) lives on a volume.
# Group 0 can write /data, so the container can also run as the host user (deploy/ does that
# so it can read the mTLS key in certs/, which is mode 600).
RUN useradd -r -u 1002 -g root engine \
 && mkdir -p /data && chown engine:root /data && chmod 0770 /data
USER engine
VOLUME ["/data"]
EXPOSE 50051
ENTRYPOINT ["/usr/local/bin/matching_engine_server"]
