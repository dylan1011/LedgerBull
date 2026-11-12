#pragma once

#include "matching_engine.grpc.pb.h"

#include <mutex>

namespace ledgerbull {
class MatchingEngine;
}

namespace ledgerbull::grpc_server {

/// Thin gRPC adapter over the existing MatchingEngine (2A/2B/2C). Translates protobuf
/// requests into engine calls and back — no matching or recovery logic here.
///
/// Thread safety: the synchronous gRPC server dispatches handlers on a thread pool, but
/// `MatchingEngine` / `OrderBook` / `EventLog` are single-threaded by design (no internal
/// locking, deterministic sequence numbers, append-only WAL). Every handler therefore takes
/// `engine_mutex_` so the engine sees one operation at a time. This serialises the hot path
/// (acceptable for the demo scale; a lock-free SPSC queue is the Phase 9+ upgrade).
class MatchingEngineServiceImpl final : public api::MatchingEngine::Service {
public:
    explicit MatchingEngineServiceImpl(ledgerbull::MatchingEngine* engine);

    ::grpc::Status SubmitOrder(::grpc::ServerContext* context,
                               const ::ledgerbull::api::SubmitOrderRequest* request,
                               ::ledgerbull::api::SubmitOrderResponse* response) override;

    ::grpc::Status CancelOrder(::grpc::ServerContext* context,
                               const ::ledgerbull::api::CancelOrderRequest* request,
                               ::ledgerbull::api::CancelOrderResponse* response) override;

    ::grpc::Status QueryBook(::grpc::ServerContext* context,
                             const ::ledgerbull::api::BookQueryRequest* request,
                             ::ledgerbull::api::BookQueryResponse* response) override;

private:
    ledgerbull::MatchingEngine* engine_;
    std::mutex engine_mutex_;
};

}  // namespace ledgerbull::grpc_server
