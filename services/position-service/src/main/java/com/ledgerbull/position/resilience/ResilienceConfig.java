package com.ledgerbull.position.resilience;

import io.github.resilience4j.circuitbreaker.CircuitBreaker;
import java.util.List;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.boot.actuate.health.HealthIndicator;
import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

@Configuration
@EnableConfigurationProperties(ResilienceConfig.Props.class)
public class ResilienceConfig {

    @ConfigurationProperties(prefix = "ledgerbull.resilience")
    public record Props(Breakers.Settings execution) {
    }

    /** Phase 9: when execution is down, polls fail fast instead of each waiting for a timeout. */
    @Bean
    CircuitBreaker executionServiceBreaker(Props props) {
        return Breakers.create("executionService", props.execution(), t -> true);
    }

    @Bean
    HealthIndicator executionServiceHealthIndicator(@Qualifier("executionServiceBreaker") CircuitBreaker breaker) {
        return new BreakerHealthIndicator(breaker);
    }

    /** Phase 10: breaker state gauge in /actuator/prometheus. */
    @Bean
    BreakerMetrics breakerMetrics(@Qualifier("executionServiceBreaker") CircuitBreaker breaker) {
        return new BreakerMetrics(List.of(breaker));
    }
}
