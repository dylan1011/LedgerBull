package com.ledgerbull.apigateway.resilience;

import io.github.resilience4j.circuitbreaker.CircuitBreaker;
import java.util.LinkedHashMap;
import java.util.Map;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

/** Phase 9: GET /api/gateway/circuits (any signed-in user) shows each backend breaker. */
@RestController
public class CircuitsController {

    private final Map<String, CircuitBreaker> breakers;

    public CircuitsController(BackendBreakers backendBreakers) {
        this.breakers = new java.util.TreeMap<>(backendBreakers.byBackend());
    }

    @GetMapping("/api/gateway/circuits")
    public Map<String, Map<String, Object>> circuits() {
        Map<String, Map<String, Object>> out = new LinkedHashMap<>();
        breakers.forEach((name, b) -> {
            Map<String, Object> row = new LinkedHashMap<>();
            row.put("state", b.getState().name());
            row.put("failure_rate_percent", b.getMetrics().getFailureRate());
            row.put("failed_calls", b.getMetrics().getNumberOfFailedCalls());
            row.put("not_permitted_calls", b.getMetrics().getNumberOfNotPermittedCalls());
            out.put(name, row);
        });
        return out;
    }
}
