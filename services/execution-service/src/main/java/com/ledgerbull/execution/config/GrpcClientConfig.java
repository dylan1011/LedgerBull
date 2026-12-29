package com.ledgerbull.execution.config;

import io.github.resilience4j.circuitbreaker.CircuitBreaker;
import io.grpc.ChannelCredentials;
import io.grpc.Grpc;
import io.grpc.ManagedChannel;
import io.grpc.ManagedChannelBuilder;
import io.grpc.TlsChannelCredentials;
import jakarta.annotation.PreDestroy;
import java.io.File;
import java.io.IOException;
import java.io.UncheckedIOException;
import ledgerbull.api.MatchingEngineGrpc;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

@Configuration
public class GrpcClientConfig {

    private static final Logger log = LoggerFactory.getLogger(GrpcClientConfig.class);

    private ManagedChannel channel;

    @Bean
    MatchingEngineGrpc.MatchingEngineBlockingStub matchingEngineStub(
            MatchingEngineProperties props, @Qualifier("matchingEngineBreaker") CircuitBreaker breaker) {
        if (props.tlsEnabled()) {
            channel = Grpc.newChannelBuilderForAddress(props.host(), props.port(), tlsCredentials(props.tls()))
                    .build();
            log.info("Matching engine channel: mTLS to {}:{}", props.host(), props.port());
        } else {
            log.warn("Matching engine channel is PLAINTEXT ({}:{}). Set ENGINE_TLS_ENABLED=true for mTLS.",
                    props.host(), props.port());
            channel = ManagedChannelBuilder.forAddress(props.host(), props.port()).usePlaintext().build();
        }
        // Phase 9: when the breaker allows a trial call (HALF_OPEN), reconnect now instead of
        // waiting out gRPC's growing reconnect backoff, so recovery is fast after an outage.
        ManagedChannel ch = channel;
        breaker.getEventPublisher().onStateTransition(event -> {
            if (event.getStateTransition().getToState() == CircuitBreaker.State.HALF_OPEN) {
                log.info("matchingEngine breaker HALF_OPEN: resetting gRPC reconnect backoff");
                ch.resetConnectBackoff();
            }
        });
        return MatchingEngineGrpc.newBlockingStub(channel);
    }

    /** Client cert + key (PKCS#8 PEM) to prove who we are; the CA to check the engine's cert. */
    static ChannelCredentials tlsCredentials(MatchingEngineProperties.Tls tls) {
        try {
            return TlsChannelCredentials.newBuilder()
                    .keyManager(requireFile(tls.cert(), "cert"), requireFile(tls.key(), "key"))
                    .trustManager(requireFile(tls.ca(), "ca"))
                    .build();
        } catch (IOException ex) {
            throw new UncheckedIOException("cannot load engine mTLS files", ex);
        }
    }

    private static File requireFile(String path, String what) {
        if (path == null || path.isBlank()) {
            throw new IllegalStateException("matching-engine.tls." + what + " is required when TLS is enabled");
        }
        File file = new File(path);
        if (!file.canRead()) {
            throw new IllegalStateException("matching-engine.tls." + what + " not readable: " + path);
        }
        return file;
    }

    @PreDestroy
    void shutdownChannel() {
        if (channel != null) {
            channel.shutdown();
        }
    }
}
