package com.ledgerbull.position.client;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.ledgerbull.position.resilience.Breakers;
import io.github.resilience4j.circuitbreaker.CircuitBreaker;
import org.junit.jupiter.api.Test;
import org.springframework.web.client.ResourceAccessException;
import org.springframework.web.client.RestClient;

class ExecutionClientBreakerTest {

    private static CircuitBreaker breaker() {
        return Breakers.create("executionService", new Breakers.Settings(4, 2, 50f, 60, 1), t -> true);
    }

    @Test
    void openBreakerSkipsTheCallEntirely() {
        RestClient rest = mock(RestClient.class);
        CircuitBreaker breaker = breaker();
        breaker.transitionToOpenState();

        assertFalse(new ExecutionClient(rest, breaker).fetchFillsAfter(0).executionReachable());
        verifyNoInteractions(rest);
    }

    @Test
    void repeatedFailuresOpenTheBreaker() {
        RestClient rest = mock(RestClient.class);
        when(rest.get()).thenThrow(new ResourceAccessException("connection refused"));
        CircuitBreaker breaker = breaker();
        ExecutionClient client = new ExecutionClient(rest, breaker);

        client.fetchFillsAfter(0);
        client.fetchFillsAfter(0);

        assertEquals(CircuitBreaker.State.OPEN, breaker.getState());
    }
}
