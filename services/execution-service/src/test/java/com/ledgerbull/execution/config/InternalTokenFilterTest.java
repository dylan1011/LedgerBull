package com.ledgerbull.execution.config;

import static org.junit.jupiter.api.Assertions.assertEquals;

import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;

class InternalTokenFilterTest {

    private final AtomicInteger passed = new AtomicInteger();

    private int call(String token, String uri, String header) throws Exception {
        MockHttpServletRequest req = new MockHttpServletRequest("GET", uri);
        if (header != null) {
            req.addHeader(InternalTokenFilter.HEADER, header);
        }
        MockHttpServletResponse res = new MockHttpServletResponse();
        new InternalTokenFilter(token).doFilter(req, res, (rq, rs) -> passed.incrementAndGet());
        return res.getStatus();
    }

    @Test
    void apiNeedsTheRightToken() throws Exception {
        assertEquals(401, call("s3cret", "/api/anything", null));
        assertEquals(401, call("s3cret", "/api/anything", "wrong"));
        assertEquals(200, call("s3cret", "/api/anything", "s3cret"));
        assertEquals(1, passed.get());
    }

    @Test
    void actuatorStaysOpen() throws Exception {
        assertEquals(200, call("s3cret", "/actuator/health", null));
    }

    @Test
    void emptyTokenTurnsCheckOff() throws Exception {
        assertEquals(200, call("", "/api/anything", null));
    }
}
