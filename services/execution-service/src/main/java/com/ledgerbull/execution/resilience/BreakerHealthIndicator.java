package com.ledgerbull.execution.resilience;

import io.github.resilience4j.circuitbreaker.CircuitBreaker;
import org.springframework.boot.actuate.health.Health;
import org.springframework.boot.actuate.health.HealthIndicator;

/** Shows a circuit breaker in /actuator/health: CLOSED = UP, HALF_OPEN = UNKNOWN, OPEN = DOWN. */
public class BreakerHealthIndicator implements HealthIndicator {

    private final CircuitBreaker breaker;

    public BreakerHealthIndicator(CircuitBreaker breaker) {
        this.breaker = breaker;
    }

    @Override
    public Health health() {
        CircuitBreaker.State state = breaker.getState();
        Health.Builder builder = switch (state) {
            case CLOSED, DISABLED -> Health.up();
            case HALF_OPEN -> Health.unknown();
            default -> Health.down();
        };
        CircuitBreaker.Metrics m = breaker.getMetrics();
        return builder
                .withDetail("state", state.name())
                .withDetail("failureRatePercent", m.getFailureRate())
                .withDetail("failedCalls", m.getNumberOfFailedCalls())
                .withDetail("notPermittedCalls", m.getNumberOfNotPermittedCalls())
                .build();
    }
}
