package com.ledgerbull.apigateway.resilience;

import io.github.resilience4j.circuitbreaker.CircuitBreaker;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.net.ConnectException;
import java.net.NoRouteToHostException;
import java.net.SocketTimeoutException;
import java.net.http.HttpConnectTimeoutException;
import java.net.http.HttpTimeoutException;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.concurrent.TimeUnit;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.web.client.ResourceAccessException;
import org.springframework.web.filter.OncePerRequestFilter;

/**
 * Phase 9: one circuit breaker per backend service at the gateway.
 *
 * <ul>
 *   <li>A backend that is down (connection refused, timeout) gives a clean 503 JSON with
 *       {@code Retry-After}, never a 500 stack trace.</li>
 *   <li>After repeated failures the breaker OPENS and the gateway answers 503 at once, without
 *       calling the backend, until a HALF_OPEN trial call works again.</li>
 *   <li>Only "backend not answering" counts: connection errors, timeouts, and 502/504. A 503
 *       from a backend is its own answer (for example "engine unavailable") and is passed on.</li>
 * </ul>
 */
public class BackendGuardFilter extends OncePerRequestFilter {

    private static final Logger log = LoggerFactory.getLogger(BackendGuardFilter.class);

    /** Path prefix -> backend name. Order matters only for readability; prefixes do not overlap. */
    static final Map<String, String> ROUTES = new LinkedHashMap<>();

    static {
        ROUTES.put("/api/execution/", "execution-service");
        ROUTES.put("/api/positions", "position-service");
        ROUTES.put("/api/market-data/", "market-data-service");
        ROUTES.put("/api/signals", "strategy-signal-service");
        ROUTES.put("/api/strategy/", "strategy-signal-service");
        ROUTES.put("/api/auth/", "auth-service");
    }

    private final Map<String, CircuitBreaker> breakers;
    private final long openSeconds;

    public BackendGuardFilter(Map<String, CircuitBreaker> breakers, long openSeconds) {
        this.breakers = breakers;
        this.openSeconds = openSeconds;
    }

    static String backendFor(String uri) {
        for (Map.Entry<String, String> e : ROUTES.entrySet()) {
            if (uri.startsWith(e.getKey())) {
                return e.getValue();
            }
        }
        return null;
    }

    @Override
    protected boolean shouldNotFilter(HttpServletRequest request) {
        return backendFor(request.getRequestURI()) == null;
    }

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain)
            throws ServletException, IOException {
        String backend = backendFor(request.getRequestURI());
        CircuitBreaker breaker = breakers.get(backend);
        if (breaker == null) {
            chain.doFilter(request, response);
            return;
        }
        if (!breaker.tryAcquirePermission()) {
            unavailable(response, backend, "circuit open, failing fast");
            return;
        }
        long started = System.nanoTime();
        try {
            chain.doFilter(request, response);
        } catch (ServletException | IOException | RuntimeException ex) {
            if (!isBackendDown(ex)) {
                breaker.onSuccess(System.nanoTime() - started, TimeUnit.NANOSECONDS);
                throw ex;
            }
            breaker.onError(System.nanoTime() - started, TimeUnit.NANOSECONDS, ex);
            log.warn("{} not answering ({}); breaker {}", backend, rootName(ex), breaker.getState());
            if (!response.isCommitted()) {
                response.resetBuffer();
                unavailable(response, backend, "backend not answering");
            }
            return;
        }
        int status = response.getStatus();
        long took = System.nanoTime() - started;
        if (status == 502 || status == 504) {
            breaker.onError(took, TimeUnit.NANOSECONDS, new IllegalStateException("HTTP " + status));
        } else {
            breaker.onSuccess(took, TimeUnit.NANOSECONDS);
        }
    }

    private void unavailable(HttpServletResponse response, String backend, String reason) throws IOException {
        response.setStatus(503);
        response.setHeader("Retry-After", String.valueOf(openSeconds));
        response.setContentType("application/json");
        response.getWriter().write("{\"error\":\"service_unavailable\",\"service\":\"" + backend
                + "\",\"reason\":\"" + reason + "\"}");
    }

    static boolean isBackendDown(Throwable ex) {
        for (Throwable t = ex; t != null; t = t.getCause()) {
            if (t instanceof ConnectException
                    || t instanceof NoRouteToHostException
                    || t instanceof SocketTimeoutException
                    || t instanceof HttpConnectTimeoutException
                    || t instanceof HttpTimeoutException
                    || t instanceof ResourceAccessException) {
                return true;
            }
            if (t.getCause() == t) {
                break;
            }
        }
        return false;
    }

    private static String rootName(Throwable ex) {
        Throwable t = ex;
        while (t.getCause() != null && t.getCause() != t) {
            t = t.getCause();
        }
        return t.getClass().getSimpleName();
    }
}
