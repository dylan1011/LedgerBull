package com.ledgerbull.execution.config;

import org.springframework.boot.context.properties.ConfigurationProperties;

/**
 * Where the matching engine is, and (Phase 8) the mTLS client files. With {@code tls.enabled}
 * the channel presents {@code cert}/{@code key} and trusts only {@code ca}.
 */
@ConfigurationProperties(prefix = "matching-engine")
public record MatchingEngineProperties(String host, int port, Tls tls) {

    public record Tls(boolean enabled, String cert, String key, String ca) {
    }

    public boolean tlsEnabled() {
        return tls != null && tls.enabled();
    }
}
