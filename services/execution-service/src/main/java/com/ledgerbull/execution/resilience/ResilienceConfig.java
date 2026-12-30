package com.ledgerbull.execution.resilience;

import com.ledgerbull.execution.metrics.BreakerMetrics;
import com.ledgerbull.execution.web.error.EngineUnavailableException;
import io.github.resilience4j.circuitbreaker.CircuitBreaker;
import java.util.List;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.boot.actuate.health.HealthIndicator;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.scheduling.annotation.EnableScheduling;

@Configuration
@EnableScheduling
@EnableConfigurationProperties(ResilienceProperties.class)
public class ResilienceConfig {

    /** Only "the engine is not answering" counts as a failure; a normal reject does not. */
    @Bean
    CircuitBreaker matchingEngineBreaker(ResilienceProperties props) {
        return Breakers.create("matchingEngine", props.engine(), t -> t instanceof EngineUnavailableException);
    }

    /** PositionClient reports failures itself (fetch unavailable after retries). */
    @Bean
    CircuitBreaker positionServiceBreaker(ResilienceProperties props) {
        return Breakers.create("positionService", props.position(), t -> true);
    }

    @Bean
    HealthIndicator matchingEngineHealthIndicator(@Qualifier("matchingEngineBreaker") CircuitBreaker breaker) {
        return new BreakerHealthIndicator(breaker);
    }

    @Bean
    HealthIndicator positionServiceHealthIndicator(@Qualifier("positionServiceBreaker") CircuitBreaker breaker) {
        return new BreakerHealthIndicator(breaker);
    }

    /** Phase 10: breaker state gauges in /actuator/prometheus. */
    @Bean
    BreakerMetrics breakerMetrics(
            @Qualifier("matchingEngineBreaker") CircuitBreaker engine,
            @Qualifier("positionServiceBreaker") CircuitBreaker position) {
        return new BreakerMetrics(List.of(engine, position));
    }
}
