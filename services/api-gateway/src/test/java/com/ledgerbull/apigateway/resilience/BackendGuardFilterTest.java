package com.ledgerbull.apigateway.resilience;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import io.github.resilience4j.circuitbreaker.CircuitBreaker;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import java.net.ConnectException;
import java.util.Map;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.web.client.ResourceAccessException;

class BackendGuardFilterTest {

    private CircuitBreaker breaker;
    private BackendGuardFilter filter;
    private final AtomicInteger backendCalls = new AtomicInteger();

    @BeforeEach
    void setUp() {
        breaker = Breakers.create("execution-service", new Breakers.Settings(4, 2, 50f, 60, 1), t -> true);
        filter = new BackendGuardFilter(Map.of("execution-service", breaker), 10);
    }

    private MockHttpServletResponse call(String uri, FilterChain chain) throws Exception {
        MockHttpServletResponse res = new MockHttpServletResponse();
        filter.doFilter(new MockHttpServletRequest("GET", uri), res, chain);
        return res;
    }

    private FilterChain down() {
        return (rq, rs) -> {
            backendCalls.incrementAndGet();
            throw new ServletException(new ResourceAccessException("I/O error", new ConnectException("refused")));
        };
    }

    @Test
    void backendDownGivesClean503() throws Exception {
        MockHttpServletResponse res = call("/api/execution/orders", down());
        assertEquals(503, res.getStatus());
        assertEquals("10", res.getHeader("Retry-After"));
        assertTrue(res.getContentAsString().contains("\"service\":\"execution-service\""));
        assertTrue(res.getContentAsString().contains("backend not answering"));
    }

    @Test
    void repeatedFailuresOpenTheCircuitAndStopCallingTheBackend() throws Exception {
        call("/api/execution/orders", down());
        call("/api/execution/orders", down());
        assertEquals(CircuitBreaker.State.OPEN, breaker.getState());

        MockHttpServletResponse fast = call("/api/execution/orders", down());

        assertEquals(503, fast.getStatus());
        assertTrue(fast.getContentAsString().contains("circuit open"));
        assertEquals(2, backendCalls.get());
    }

    @Test
    void gateway502And504CountAsFailuresButBackend503DoesNot() throws Exception {
        call("/api/execution/book/BTC-USD", (rq, rs) -> ((MockHttpServletResponse) rs).setStatus(503));
        call("/api/execution/book/BTC-USD", (rq, rs) -> ((MockHttpServletResponse) rs).setStatus(503));
        assertEquals(CircuitBreaker.State.CLOSED, breaker.getState());

        call("/api/execution/book/BTC-USD", (rq, rs) -> ((MockHttpServletResponse) rs).setStatus(504));
        call("/api/execution/book/BTC-USD", (rq, rs) -> ((MockHttpServletResponse) rs).setStatus(502));
        assertEquals(CircuitBreaker.State.OPEN, breaker.getState());
    }

    @Test
    void otherErrorsAreRethrownAndNotCounted() {
        FilterChain bug = (rq, rs) -> {
            throw new IllegalArgumentException("bug");
        };
        for (int i = 0; i < 5; i++) {
            assertThrows(IllegalArgumentException.class, () -> call("/api/execution/orders", bug));
        }
        assertEquals(CircuitBreaker.State.CLOSED, breaker.getState());
    }

    @Test
    void halfOpenSuccessCloses() throws Exception {
        breaker.transitionToOpenState();
        breaker.transitionToHalfOpenState();
        call("/api/execution/orders", (rq, rs) -> ((MockHttpServletResponse) rs).setStatus(200));
        assertEquals(CircuitBreaker.State.CLOSED, breaker.getState());
    }

    @Test
    void routesMapToBackends() {
        assertEquals("position-service", BackendGuardFilter.backendFor("/api/positions/BTC-USD"));
        assertEquals("strategy-signal-service", BackendGuardFilter.backendFor("/api/strategy/status"));
        assertEquals("auth-service", BackendGuardFilter.backendFor("/api/auth/login"));
        assertNull(BackendGuardFilter.backendFor("/api/gateway/circuits"));
    }
}
