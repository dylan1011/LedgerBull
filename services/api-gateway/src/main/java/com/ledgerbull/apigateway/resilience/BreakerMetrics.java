package com.ledgerbull.apigateway.resilience;

import io.github.resilience4j.circuitbreaker.CircuitBreaker;
import io.micrometer.core.instrument.FunctionCounter;
import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.binder.MeterBinder;
import java.util.List;

/**
 * Phase 10: circuit breaker state and call counts for Prometheus.
 * {@code ledgerbull_breaker_state{name}} is 0 CLOSED, 1 OPEN, 2 HALF_OPEN (other states -1).
 */
public class BreakerMetrics implements MeterBinder {

    private final List<CircuitBreaker> breakers;

    public BreakerMetrics(List<CircuitBreaker> breakers) {
        this.breakers = List.copyOf(breakers);
    }

    public static double stateValue(CircuitBreaker.State state) {
        return switch (state) {
            case CLOSED -> 0;
            case OPEN -> 1;
            case HALF_OPEN -> 2;
            default -> -1;
        };
    }

    @Override
    public void bindTo(MeterRegistry registry) {
        for (CircuitBreaker b : breakers) {
            Gauge.builder("ledgerbull.breaker.state", b, cb -> stateValue(cb.getState()))
                    .description("Circuit breaker state: 0 CLOSED, 1 OPEN, 2 HALF_OPEN")
                    .tag("name", b.getName())
                    .register(registry);
            FunctionCounter.builder("ledgerbull.breaker.calls", b, cb -> cb.getMetrics().getNumberOfNotPermittedCalls())
                    .description("Calls refused because the breaker was open")
                    .tag("name", b.getName())
                    .tag("kind", "not_permitted")
                    .register(registry);
            Gauge.builder("ledgerbull.breaker.failure.rate", b, cb -> cb.getMetrics().getFailureRate())
                    .description("Failure rate in the sliding window, percent (-1 until enough calls)")
                    .tag("name", b.getName())
                    .register(registry);
        }
    }
}
