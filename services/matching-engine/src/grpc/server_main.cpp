#include "ledgerbull/event_log.hpp"
#include "ledgerbull/matching_engine.hpp"
#include "ledgerbull/grpc/matching_engine_service.hpp"

#include <grpcpp/ext/proto_server_reflection_plugin.h>
#include <grpcpp/grpcpp.h>
#include <grpcpp/health_check_service_interface.h>

#include <chrono>
#include <csignal>
#include <cstdlib>
#include <fstream>
#include <iostream>
#include <memory>
#include <sstream>
#include <stdexcept>
#include <string>
#include <thread>

namespace {

std::string grpc_port() {
    if (const char* env = std::getenv("LEDGERBULL_ENGINE_GRPC_PORT")) {
        if (*env != '\0') {
            return env;
        }
    }
    return "50051";
}

// Phase 9: graceful shutdown. The signal handler only sets this flag (async-signal-safe);
// a watcher thread sees it and stops the server cleanly.
volatile std::sig_atomic_t g_stop_requested = 0;

extern "C" void on_stop_signal(int /*signum*/) {
    g_stop_requested = 1;
}

const char* env_or_null(const char* name) {
    const char* value = std::getenv(name);
    return (value != nullptr && *value != '\0') ? value : nullptr;
}

std::string read_file(const char* path) {
    std::ifstream in(path, std::ios::binary);
    if (!in) {
        throw std::runtime_error(std::string("cannot read ") + path);
    }
    std::ostringstream buf;
    buf << in.rdbuf();
    return buf.str();
}

// Phase 8: mutual TLS. When all three env vars are set the server only accepts clients that
// present a certificate signed by the CA (execution-service). With none set it runs plaintext
// for local tests and says so loudly. Setting only some of them is a config error.
std::shared_ptr<grpc::ServerCredentials> server_credentials() {
    const char* cert = env_or_null("LEDGERBULL_ENGINE_TLS_CERT");
    const char* key = env_or_null("LEDGERBULL_ENGINE_TLS_KEY");
    const char* ca = env_or_null("LEDGERBULL_ENGINE_TLS_CA");
    if (cert == nullptr && key == nullptr && ca == nullptr) {
        std::cout << "  tls:    OFF (plaintext). Set LEDGERBULL_ENGINE_TLS_CERT/KEY/CA for mTLS.\n";
        return grpc::InsecureServerCredentials();
    }
    if (cert == nullptr || key == nullptr || ca == nullptr) {
        throw std::runtime_error(
            "set all of LEDGERBULL_ENGINE_TLS_CERT, LEDGERBULL_ENGINE_TLS_KEY, LEDGERBULL_ENGINE_TLS_CA");
    }
    grpc::SslServerCredentialsOptions options(GRPC_SSL_REQUEST_AND_REQUIRE_CLIENT_CERTIFICATE_AND_VERIFY);
    options.pem_root_certs = read_file(ca);
    options.pem_key_cert_pairs.push_back({read_file(key), read_file(cert)});
    std::cout << "  tls:    mTLS ON (client certificate required)\n";
    return grpc::SslServerCredentials(options);
}

}  // namespace

int main() {
    const std::string port = grpc_port();
    const std::string log_path = ledgerbull::EventLog::default_log_path();
    const std::string listen_addr = "0.0.0.0:" + port;

    std::cout << "LedgerBull matching engine gRPC server\n";
    std::cout << "  listen: " << listen_addr << "\n";
    std::cout << "  log:    " << log_path << "\n";
    std::cout << "  port env: LEDGERBULL_ENGINE_GRPC_PORT (default 50051)\n";

    ledgerbull::MatchingEngine engine("BTC-USD", log_path, true);
    if (!engine.replay_warnings().empty()) {
        std::cout << "Replay warnings:\n";
        for (const auto& w : engine.replay_warnings()) {
            std::cout << "  - " << w << '\n';
        }
    }

    ledgerbull::grpc_server::MatchingEngineServiceImpl service(&engine);

    grpc::EnableDefaultHealthCheckService(true);
    // Server reflection lets grpcurl discover services without a local .proto file.
    grpc::reflection::InitProtoReflectionServerBuilderPlugin();

    std::cout << "  reflection: enabled\n";
    std::cout << "  service:    ledgerbull.api.MatchingEngine\n";
    std::cout << "              (proto package ledgerbull.api — use this name with grpcurl)\n";

    std::shared_ptr<grpc::ServerCredentials> credentials;
    try {
        credentials = server_credentials();
    } catch (const std::exception& ex) {
        std::cerr << "TLS config error: " << ex.what() << '\n';
        return 1;
    }

    grpc::ServerBuilder builder;
    builder.AddListeningPort(listen_addr, credentials);
    builder.RegisterService(&service);
    std::unique_ptr<grpc::Server> server(builder.BuildAndStart());
    if (!server) {
        std::cerr << "Failed to start gRPC server on " << listen_addr << '\n';
        return 1;
    }

    std::signal(SIGTERM, on_stop_signal);
    std::signal(SIGINT, on_stop_signal);
    // Stop accepting new calls, give in-flight calls up to 3 s to finish, then exit. Every
    // accepted order was already flushed to the event log before the book changed, so a
    // restart replays to exactly the same book.
    std::thread watcher([&server]() {
        while (g_stop_requested == 0) {
            std::this_thread::sleep_for(std::chrono::milliseconds(100));
        }
        std::cout << "Stop signal received: draining in-flight calls (max 3s)...\n";
        server->Shutdown(std::chrono::system_clock::now() + std::chrono::seconds(3));
    });

    std::cout << "Server ready.\n";
    server->Wait();
    g_stop_requested = 1;  // also ends the watcher if Wait() returned for another reason
    watcher.join();
    std::cout << "Server stopped cleanly.\n";
    return 0;
}
