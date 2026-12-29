package com.ledgerbull.execution.resilience;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.ledgerbull.execution.client.MatchingEngineClient;
import com.ledgerbull.execution.web.error.EngineTimeoutException;
import com.ledgerbull.execution.web.error.EngineUnavailableException;
import io.github.resilience4j.circuitbreaker.CircuitBreaker;
import io.grpc.Status;
import io.grpc.StatusRuntimeException;
import java.util.concurrent.TimeUnit;
import ledgerbull.api.MatchingEngineGrpc;
import ledgerbull.api.MatchingEngineOuterClass;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/** Deadline on every call, breaker opens on outages only, fails fast while open, recovers. */
class MatchingEngineClientResilienceTest {

    private MatchingEngineGrpc.MatchingEngineBlockingStub stub;
    private CircuitBreaker breaker;
    private MatchingEngineClient client;

    @BeforeEach
    void setUp() {
        stub = mock(MatchingEngineGrpc.MatchingEngineBlockingStub.class);
        when(stub.withDeadlineAfter(anyLong(), any(TimeUnit.class))).thenReturn(stub);
        breaker = Breakers.create("matchingEngine", new Breakers.Settings(4, 2, 50f, 60, 1),
                t -> t instanceof EngineUnavailableException);
        client = new MatchingEngineClient(stub, breaker, new ResilienceProperties(750, null, null));
    }

    private static StatusRuntimeException status(Status s) {
        return new StatusRuntimeException(s);
    }

    private static MatchingEngineOuterClass.BookQueryResponse emptyBook() {
        return MatchingEngineOuterClass.BookQueryResponse.getDefaultInstance();
    }

    @Test
    void everyCallUsesTheDeadline() {
        when(stub.queryBook(any())).thenReturn(emptyBook());
        client.queryBook("BTC-USD");
        verify(stub).withDeadlineAfter(750L, TimeUnit.MILLISECONDS);
    }

    @Test
    void outagesOpenTheBreakerThenCallsFailFastWithoutTouchingTheEngine() {
        when(stub.queryBook(any())).thenThrow(status(Status.UNAVAILABLE));

        EngineUnavailableException first = assertThrows(EngineUnavailableException.class, () -> client.queryBook("BTC-USD"));
        assertEquals("matching engine unreachable", first.getMessage());
        assertThrows(EngineUnavailableException.class, () -> client.queryBook("BTC-USD"));
        assertEquals(CircuitBreaker.State.OPEN, breaker.getState());

        EngineUnavailableException fast = assertThrows(EngineUnavailableException.class, () -> client.queryBook("BTC-USD"));
        assertTrue(fast.getMessage().contains("circuit open"));
        verify(stub, times(2)).queryBook(any()); // the third call never reached the engine
    }

    @Test
    void deadlineExceededIsATimeoutWithUnknownOutcome() {
        when(stub.submitOrder(any())).thenThrow(status(Status.DEADLINE_EXCEEDED));
        EngineTimeoutException ex = assertThrows(EngineTimeoutException.class,
                () -> client.submitOrder("1", "BTC-USD", "BUY", "LIMIT", 10_000, 1));
        assertTrue(ex.getMessage().contains("outcome unknown"));
    }

    @Test
    void businessErrorsDoNotOpenTheBreaker() {
        when(stub.queryBook(any())).thenThrow(status(Status.INVALID_ARGUMENT));
        for (int i = 0; i < 10; i++) {
            assertThrows(StatusRuntimeException.class, () -> client.queryBook("BTC-USD"));
        }
        assertEquals(CircuitBreaker.State.CLOSED, breaker.getState());
    }

    @Test
    void halfOpenTrialSuccessClosesTheBreaker() {
        breaker.transitionToOpenState();
        breaker.transitionToHalfOpenState();
        when(stub.queryBook(any())).thenReturn(emptyBook());

        client.queryBook("BTC-USD");

        assertEquals(CircuitBreaker.State.CLOSED, breaker.getState());
    }

    @Test
    void halfOpenTrialFailureOpensAgain() {
        breaker.transitionToOpenState();
        breaker.transitionToHalfOpenState();
        when(stub.queryBook(any())).thenThrow(status(Status.UNAVAILABLE));

        assertThrows(EngineUnavailableException.class, () -> client.queryBook("BTC-USD"));

        assertEquals(CircuitBreaker.State.OPEN, breaker.getState());
    }

    @Test
    void healthIndicatorFollowsBreakerState() {
        BreakerHealthIndicator health = new BreakerHealthIndicator(breaker);
        assertEquals("UP", health.health().getStatus().getCode());
        breaker.transitionToOpenState();
        assertEquals("DOWN", health.health().getStatus().getCode());
        assertEquals("OPEN", health.health().getDetails().get("state"));
        breaker.transitionToHalfOpenState();
        assertEquals("UNKNOWN", health.health().getStatus().getCode());
    }
}
