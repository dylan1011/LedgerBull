package com.ledgerbull.apigateway.resilience;

import io.github.resilience4j.circuitbreaker.CircuitBreaker;
import io.github.resilience4j.circuitbreaker.CircuitBreakerConfig;
import java.time.Duration;
import java.util.function.Predicate;

/**
 * Phase 9: one place that builds circuit breakers with the same rules everywhere.
 *
 * <p>Count-based window: after at least {@code minimumCalls} calls, if {@code failureRatePercent}
 * of the last {@code windowSize} failed, the breaker OPENS and calls fail fast (no waiting for a
 * timeout). After {@code openSeconds} it goes HALF_OPEN and lets {@code halfOpenCalls} trial calls
 * through: if they work it CLOSES, if not it opens again.
 */
public final class Breakers {

    private Breakers() {
    }

    public record Settings(int windowSize, int minimumCalls, float failureRatePercent, long openSeconds, int halfOpenCalls) {

        public static final Settings DEFAULT = new Settings(10, 5, 50f, 10, 2);

        public Settings orDefault() {
            return windowSize <= 0 ? DEFAULT : this;
        }
    }

    public static CircuitBreaker create(String name, Settings settings, Predicate<Throwable> isFailure) {
        Settings s = settings == null ? Settings.DEFAULT : settings.orDefault();
        CircuitBreakerConfig config = CircuitBreakerConfig.custom()
                .slidingWindowType(CircuitBreakerConfig.SlidingWindowType.COUNT_BASED)
                .slidingWindowSize(s.windowSize())
                .minimumNumberOfCalls(Math.min(s.minimumCalls(), s.windowSize()))
                .failureRateThreshold(s.failureRatePercent())
                .waitDurationInOpenState(Duration.ofSeconds(Math.max(1, s.openSeconds())))
                .permittedNumberOfCallsInHalfOpenState(Math.max(1, s.halfOpenCalls()))
                .automaticTransitionFromOpenToHalfOpenEnabled(true)
                .recordException(isFailure::test)
                .build();
        return CircuitBreaker.of(name, config);
    }
}
