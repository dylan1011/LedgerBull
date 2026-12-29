package com.ledgerbull.apigateway.security;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.data.redis.RedisConnectionFailureException;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.ValueOperations;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.core.context.SecurityContextHolder;

class RateLimitFilterTest {

    private StringRedisTemplate redis;
    private ValueOperations<String, String> ops;
    private RateLimitFilter filter;
    private final AtomicInteger passed = new AtomicInteger();
    private String lastKey;

    @BeforeEach
    @SuppressWarnings("unchecked")
    void setUp() {
        redis = mock(StringRedisTemplate.class);
        ops = mock(ValueOperations.class);
        when(redis.opsForValue()).thenReturn(ops);
        Clock clock = Clock.fixed(Instant.parse("2026-12-29T12:00:30Z"), ZoneOffset.UTC);
        filter = new RateLimitFilter(redis, new RateLimitProperties(true, 2, 5, 3), clock);
        SecurityContextHolder.getContext().setAuthentication(new UsernamePasswordAuthenticationToken(
                "alice", null, java.util.List.of(new SimpleGrantedAuthority("ROLE_TRADER"))));
    }

    @AfterEach
    void clear() {
        SecurityContextHolder.clearContext();
    }

    private MockHttpServletResponse send(String method, String uri, long count) throws Exception {
        when(ops.increment(anyString())).thenAnswer(inv -> {
            lastKey = inv.getArgument(0);
            return count;
        });
        MockHttpServletResponse res = new MockHttpServletResponse();
        MockHttpServletRequest req = new MockHttpServletRequest(method, uri);
        req.setRemoteAddr("10.0.0.7");
        filter.doFilter(req, res, (rq, rs) -> passed.incrementAndGet());
        return res;
    }

    @Test
    void underTheLimitPasses() throws Exception {
        MockHttpServletResponse res = send("POST", "/api/execution/orders", 2);
        assertEquals(1, passed.get());
        assertEquals("0", res.getHeader("X-RateLimit-Remaining"));
        assertEquals("ratelimit:orders:user:alice:" + (Instant.parse("2026-12-29T12:00:30Z").getEpochSecond() / 60),
                lastKey);
    }

    @Test
    void overTheOrderLimitIs429WithRetryAfter() throws Exception {
        MockHttpServletResponse res = send("POST", "/api/execution/orders", 3);
        assertEquals(0, passed.get());
        assertEquals(429, res.getStatus());
        assertEquals("30", res.getHeader("Retry-After"));
    }

    @Test
    void readsUseTheBiggerApiLimit() throws Exception {
        assertEquals(200, send("GET", "/api/execution/orders", 5).getStatus());
        assertEquals(429, send("GET", "/api/positions", 6).getStatus());
    }

    @Test
    void authIsLimitedByIpNotUser() throws Exception {
        send("POST", "/api/auth/login", 1);
        assertEquals(true, lastKey.contains(":ip:10.0.0.7:"));
        assertEquals(429, send("POST", "/api/auth/login", 4).getStatus());
    }

    @Test
    void redisDownLetsRequestThrough() throws Exception {
        when(ops.increment(anyString())).thenThrow(new RedisConnectionFailureException("down"));
        MockHttpServletResponse res = new MockHttpServletResponse();
        filter.doFilter(new MockHttpServletRequest("POST", "/api/execution/orders"), res,
                (rq, rs) -> passed.incrementAndGet());
        assertEquals(1, passed.get());
        assertNull(res.getHeader("X-RateLimit-Limit"));
    }

    @Test
    void nonApiPathsAreNotCounted() throws Exception {
        MockHttpServletResponse res = send("GET", "/favicon.ico", 999);
        assertEquals(1, passed.get());
        assertNull(lastKey);
        assertNotNull(res);
    }
}
