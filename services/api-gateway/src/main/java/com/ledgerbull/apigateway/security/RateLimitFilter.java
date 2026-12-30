package com.ledgerbull.apigateway.security;

import io.micrometer.core.instrument.Metrics;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.time.Clock;
import java.time.Duration;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.dao.DataAccessException;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.web.filter.OncePerRequestFilter;

/**
 * Phase 8: per-user request limits, counted in Redis so they hold across gateway restarts.
 * Fixed one-minute windows, one counter per (bucket, caller, minute):
 * <ul>
 *   <li>{@code orders}: POST /api/execution/orders (strictest)</li>
 *   <li>{@code auth}: /api/auth/** by client IP (slows password guessing)</li>
 *   <li>{@code api}: everything else</li>
 * </ul>
 * Over the limit returns 429 with {@code Retry-After}. If Redis is down the request is let
 * through and a WARN is logged (availability over strictness; the order path still has the
 * pre-trade risk checks).
 */
public class RateLimitFilter extends OncePerRequestFilter {

    private static final Logger log = LoggerFactory.getLogger(RateLimitFilter.class);
    static final long WINDOW_SECONDS = 60;

    private final StringRedisTemplate redis;
    private final RateLimitProperties limits;
    private final Clock clock;

    public RateLimitFilter(StringRedisTemplate redis, RateLimitProperties limits, Clock clock) {
        this.redis = redis;
        this.limits = limits;
        this.clock = clock;
    }

    @Override
    protected boolean shouldNotFilter(HttpServletRequest request) {
        return !limits.enabled() || !request.getRequestURI().startsWith("/api/");
    }

    static String bucket(HttpServletRequest request) {
        String uri = request.getRequestURI();
        if (uri.startsWith("/api/auth/")) {
            return "auth";
        }
        if ("POST".equalsIgnoreCase(request.getMethod()) && uri.equals("/api/execution/orders")) {
            return "orders";
        }
        return "api";
    }

    int limitFor(String bucket) {
        return switch (bucket) {
            case "orders" -> limits.ordersPerMinute();
            case "auth" -> limits.authPerMinute();
            default -> limits.apiPerMinute();
        };
    }

    static String caller(HttpServletRequest request, String bucket) {
        Authentication auth = SecurityContextHolder.getContext().getAuthentication();
        if (!"auth".equals(bucket) && auth != null && auth.isAuthenticated()
                && !"anonymousUser".equals(auth.getName())) {
            return "user:" + auth.getName();
        }
        return "ip:" + request.getRemoteAddr();
    }

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain)
            throws ServletException, IOException {
        String bucket = bucket(request);
        int limit = limitFor(bucket);
        long nowSeconds = clock.instant().getEpochSecond();
        long window = nowSeconds / WINDOW_SECONDS;
        String key = "ratelimit:" + bucket + ":" + caller(request, bucket) + ":" + window;

        Long count;
        try {
            count = redis.opsForValue().increment(key);
            if (count != null && count == 1L) {
                redis.expire(key, Duration.ofSeconds(WINDOW_SECONDS + 10));
            }
        } catch (DataAccessException ex) {
            log.warn("rate limit skipped, Redis unavailable: {}", ex.getClass().getSimpleName());
            Metrics.counter("ledgerbull.gateway.rate.limit.skipped", "bucket", bucket).increment();
            chain.doFilter(request, response);
            return;
        }

        long used = count == null ? 0 : count;
        response.setHeader("X-RateLimit-Limit", String.valueOf(limit));
        response.setHeader("X-RateLimit-Remaining", String.valueOf(Math.max(0, limit - used)));
        if (used > limit) {
            long retryAfter = WINDOW_SECONDS - (nowSeconds % WINDOW_SECONDS);
            // Phase 10: ledgerbull_gateway_rate_limited_total{bucket} in Prometheus.
            Metrics.counter("ledgerbull.gateway.rate.limited", "bucket", bucket).increment();
            response.setStatus(429);
            response.setHeader("Retry-After", String.valueOf(retryAfter));
            response.setContentType("application/json");
            response.getWriter().write("{\"error\":\"rate_limited\",\"bucket\":\"" + bucket
                    + "\",\"limit_per_minute\":" + limit + ",\"retry_after_seconds\":" + retryAfter + "}");
            return;
        }
        chain.doFilter(request, response);
    }
}
