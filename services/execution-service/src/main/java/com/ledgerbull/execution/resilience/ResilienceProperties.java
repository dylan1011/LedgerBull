package com.ledgerbull.execution.resilience;

import org.springframework.boot.context.properties.ConfigurationProperties;

/** Phase 9 settings: gRPC deadline to the engine, breaker rules, unknown-order check interval. */
@ConfigurationProperties(prefix = "ledgerbull.resilience")
public record ResilienceProperties(
        long engineDeadlineMs,
        Breakers.Settings engine,
        Breakers.Settings position) {

    public long engineDeadlineMsOrDefault() {
        return engineDeadlineMs <= 0 ? 2_000L : engineDeadlineMs;
    }
}
