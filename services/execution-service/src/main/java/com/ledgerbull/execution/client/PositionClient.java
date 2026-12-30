package com.ledgerbull.execution.client;

import com.ledgerbull.execution.config.InternalTokenFilter;
import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import com.ledgerbull.execution.config.RiskProperties;
import java.time.Duration;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import io.github.resilience4j.circuitbreaker.CircuitBreaker;
import java.util.concurrent.TimeUnit;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.client.SimpleClientHttpRequestFactory;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientException;
import org.springframework.web.client.RestClientResponseException;

/**
 * Reads current net position + kill-state from position-service
 * ({@code GET /api/positions/{symbol}}).
 *
 * <p>Reliability: config-driven connect/read timeouts, up to two retries with a short backoff,
 * ~1s in-memory cache per symbol. Never returns 0 on fetch failure — use
 * {@link NetPositionResult.Unavailable}. HTTP 404 (no row yet) is treated as net quantity 0 /
 * ACTIVE. Final failure after retries stays fail-closed at the risk layer.
 *
 * <p>Phase 9: a circuit breaker ({@code positionService}) wraps the fetch. After repeated failures it
 * OPENS and the client answers "unavailable" at once (no retries, no timeouts), so pre-trade risk
 * rejects quickly (fail-closed) instead of every order waiting about a second.
 */
@Component
public class PositionClient {

    private static final Logger log = LoggerFactory.getLogger(PositionClient.class);

    private static final long CACHE_TTL_MS = 1_000L;
    /** Tiny pause before a retry so a momentary hiccup can clear. */
    private static final long RETRY_BACKOFF_MS = 75L;
    /** Initial attempt + up to this many retries. */
    private static final int MAX_RETRIES = 2;

    private final RestClient restClient;
    private final CircuitBreaker breaker;
    private final long readTimeoutMs;
    // Single-instance assumption: this cache is per-JVM and not shared/replicated. Running
    // execution-service as more than one instance would let replicas see divergent stale reads
    // within the 1s TTL window; a shared cache (e.g. Redis) would be needed before scaling out.
    private final Map<String, CacheEntry> cache = new ConcurrentHashMap<>();

    public PositionClient(
            RiskProperties riskProperties,
            @Value("${ledgerbull.security.internal-token:}")
                    String internalToken,
            @Qualifier("positionServiceBreaker") CircuitBreaker breaker,
            ObjectProvider<RestClient.Builder> builders) {
        this.breaker = breaker;
        this.readTimeoutMs = Math.max(1L, riskProperties.positionServiceReadTimeoutMs());
        Duration connectTimeout = Duration.ofMillis(Math.max(1L, riskProperties.positionServiceConnectTimeoutMs()));
        Duration readTimeout = Duration.ofMillis(Math.max(1L, riskProperties.positionServiceReadTimeoutMs()));
        SimpleClientHttpRequestFactory requestFactory = new SimpleClientHttpRequestFactory();
        requestFactory.setConnectTimeout(connectTimeout);
        requestFactory.setReadTimeout(readTimeout);
        // Phase 10: Spring Boot's builder adds metrics (http.client.requests) and sends the trace
        // header (traceparent), so this call shows up as a child span in the order's trace.
        this.restClient = builders.getIfAvailable(RestClient::builder)
                .baseUrl(riskProperties.positionServiceBaseUrl())
                .requestFactory(requestFactory)
                .defaultHeader(InternalTokenFilter.HEADER,
                        internalToken == null ? "" : internalToken)
                .build();
        log.info(
                "PositionClient timeouts: connect={}ms read={}ms (retries={}, backoff={}ms, cache={}ms)",
                connectTimeout.toMillis(),
                readTimeout.toMillis(),
                MAX_RETRIES,
                RETRY_BACKOFF_MS,
                CACHE_TTL_MS);
    }

    /**
     * Current net quantity + kill-state for {@code symbol}, or unavailable if position-service
     * cannot be reached after retries.
     */
    public NetPositionResult getNetPosition(String symbol) {
        if (symbol == null || symbol.isBlank()) {
            return NetPositionResult.unavailable("blank symbol");
        }
        String key = symbol.trim();

        CacheEntry cached = cache.get(key);
        long now = System.currentTimeMillis();
        if (cached != null && now - cached.fetchedAtMs() < CACHE_TTL_MS) {
            return NetPositionResult.available(cached.netQuantity(), cached.killed(), cached.killReason());
        }

        if (!breaker.tryAcquirePermission()) {
            return NetPositionResult.unavailable("position-service circuit open (failing fast)");
        }
        long started = System.nanoTime();
        NetPositionResult result = fetchWithRetries(key, now);
        long took = System.nanoTime() - started;
        if (result instanceof NetPositionResult.Available) {
            breaker.onSuccess(took, TimeUnit.NANOSECONDS);
        } else {
            breaker.onError(took, TimeUnit.NANOSECONDS,
                    new IllegalStateException(((NetPositionResult.Unavailable) result).detail()));
        }
        return result;
    }

    /**
     * Phase 11 (found by the Toxiproxy drills): retry only failures that were quick (connection
     * refused, an instant 5xx). An attempt that already used half the read timeout was a slow or
     * hanging position-service; retrying it twice made a fail-closed answer take 3 x 2 s = 6 s.
     */
    static boolean worthRetrying(long elapsedMs, long readTimeoutMs) {
        return elapsedMs < readTimeoutMs / 2;
    }

    private NetPositionResult fetchWithRetries(String key, long now) {
        long startedMs = System.currentTimeMillis();
        NetPositionResult last = fetchOnce(key);
        if (last instanceof NetPositionResult.Available available) {
            cache.put(
                    key,
                    new CacheEntry(
                            available.netQuantity(), available.killed(), available.killReason(), now));
            return last;
        }

        for (int attempt = 1; attempt <= MAX_RETRIES; attempt++) {
            long elapsed = System.currentTimeMillis() - startedMs;
            if (!worthRetrying(elapsed, readTimeoutMs)) {
                log.warn("Position fetch failed for {} after {}ms ({}); not retrying a slow failure",
                        key, elapsed, ((NetPositionResult.Unavailable) last).detail());
                return last;
            }
            log.warn(
                    "Position fetch failed for {} ({}); retry {}/{} after {}ms",
                    key,
                    ((NetPositionResult.Unavailable) last).detail(),
                    attempt,
                    MAX_RETRIES,
                    RETRY_BACKOFF_MS);
            sleepBackoff();
            last = fetchOnce(key);
            if (last instanceof NetPositionResult.Available available) {
                cache.put(
                        key,
                        new CacheEntry(
                                available.netQuantity(),
                                available.killed(),
                                available.killReason(),
                                System.currentTimeMillis()));
                return last;
            }
        }
        // Fail-closed signal for RiskEngine — do not invent a zero position or ACTIVE kill-state.
        return last;
    }

    private void sleepBackoff() {
        try {
            Thread.sleep(RETRY_BACKOFF_MS);
        } catch (InterruptedException ex) {
            Thread.currentThread().interrupt();
        }
    }

    /**
     * Phase 11: one position read that skips the cache and the breaker, used only to warm up the
     * connection (and position-service's own first request) after start-up. True when it answered.
     */
    public boolean warmUp(String symbol) {
        return fetchOnce(symbol) instanceof NetPositionResult.Available;
    }

    private NetPositionResult fetchOnce(String symbol) {
        try {
            PositionBody body = restClient.get()
                    .uri("/api/positions/{symbol}", symbol)
                    .retrieve()
                    .body(PositionBody.class);

            if (body == null) {
                return NetPositionResult.unavailable("empty response body");
            }
            boolean killed = body.risk_status() != null && body.risk_status().equalsIgnoreCase("KILLED");
            return NetPositionResult.available(body.net_quantity(), killed, body.risk_reason());
        } catch (RestClientResponseException ex) {
            if (ex.getStatusCode().value() == 404) {
                // No position row yet → flat (known zero), ACTIVE kill-state.
                return NetPositionResult.available(0L, false, "");
            }
            return NetPositionResult.unavailable("HTTP " + ex.getStatusCode().value());
        } catch (RestClientException ex) {
            return NetPositionResult.unavailable(ex.getClass().getSimpleName() + ": " + ex.getMessage());
        }
    }

    @JsonIgnoreProperties(ignoreUnknown = true)
    private record PositionBody(long net_quantity, String risk_status, String risk_reason) {
    }

    private record CacheEntry(long netQuantity, boolean killed, String killReason, long fetchedAtMs) {
    }
}
