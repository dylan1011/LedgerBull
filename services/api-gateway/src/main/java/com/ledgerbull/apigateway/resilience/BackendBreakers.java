package com.ledgerbull.apigateway.resilience;

import io.github.resilience4j.circuitbreaker.CircuitBreaker;
import java.util.Map;

/** All backend breakers by backend name (a holder, so Spring does not treat it as a bean map). */
public record BackendBreakers(Map<String, CircuitBreaker> byBackend) {
}
