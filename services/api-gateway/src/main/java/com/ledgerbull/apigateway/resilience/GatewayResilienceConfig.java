package com.ledgerbull.apigateway.resilience;

import io.github.resilience4j.circuitbreaker.CircuitBreaker;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.Map;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.security.SecurityProperties;
import org.springframework.boot.web.servlet.FilterRegistrationBean;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

@Configuration
public class GatewayResilienceConfig {

    @Bean
    BackendBreakers backendBreakers(
            @Value("${ledgerbull.resilience.backend.window-size:10}") int window,
            @Value("${ledgerbull.resilience.backend.minimum-calls:5}") int minCalls,
            @Value("${ledgerbull.resilience.backend.failure-rate-percent:50}") float failureRate,
            @Value("${ledgerbull.resilience.backend.open-seconds:10}") long openSeconds) {
        Breakers.Settings settings = new Breakers.Settings(window, minCalls, failureRate, openSeconds, 2);
        Map<String, CircuitBreaker> map = new LinkedHashMap<>();
        for (String backend : new java.util.LinkedHashSet<>(BackendGuardFilter.ROUTES.values())) {
            map.put(backend, Breakers.create(backend, settings, t -> true));
        }
        return new BackendBreakers(Map.copyOf(map));
    }

    /** Runs after security, rate limit and identity headers: innermost, right around the proxy call. */
    @Bean
    FilterRegistrationBean<BackendGuardFilter> backendGuardFilter(
            BackendBreakers backendBreakers,
            @Value("${ledgerbull.resilience.backend.open-seconds:10}") long openSeconds) {
        FilterRegistrationBean<BackendGuardFilter> reg =
                new FilterRegistrationBean<>(new BackendGuardFilter(backendBreakers.byBackend(), openSeconds));
        reg.setOrder(SecurityProperties.DEFAULT_FILTER_ORDER + 30);
        return reg;
    }

    /** Phase 10: one breaker state gauge per backend in /actuator/prometheus. */
    @Bean
    BreakerMetrics backendBreakerMetrics(BackendBreakers backendBreakers) {
        return new BreakerMetrics(new ArrayList<>(backendBreakers.byBackend().values()));
    }
}
