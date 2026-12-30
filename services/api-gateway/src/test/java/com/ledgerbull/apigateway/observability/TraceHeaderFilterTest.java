package com.ledgerbull.apigateway.observability;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertSame;

import java.util.Collections;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.support.StaticListableBeanFactory;
import org.springframework.mock.web.MockFilterChain;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;

/** Phase 10: the gateway's own trace header replaces the caller's before the proxy call. */
class TraceHeaderFilterTest {

    @Test
    void wrapperReplacesTraceHeadersAndKeepsTheRest() {
        MockHttpServletRequest req = new MockHttpServletRequest("POST", "/api/execution/orders");
        req.addHeader("traceparent", "00-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-bbbbbbbbbbbbbbbb-01");
        req.addHeader("Content-Type", "application/json");
        String ours = "00-cccccccccccccccccccccccccccccccc-dddddddddddddddd-01";
        TraceHeaderFilter.TraceHeadersRequest wrapped =
                new TraceHeaderFilter.TraceHeadersRequest(req, Map.of("traceparent", ours));

        assertEquals(ours, wrapped.getHeader("traceparent"));
        assertEquals(ours, wrapped.getHeader("TraceParent"));
        assertEquals(List.of(ours), Collections.list(wrapped.getHeaders("traceparent")));
        assertEquals("application/json", wrapped.getHeader("Content-Type"));
        List<String> names = Collections.list(wrapped.getHeaderNames());
        assertEquals(1, names.stream().filter(n -> n.equalsIgnoreCase("traceparent")).count());
    }

    @Test
    void withoutTracingTheRequestPassesUnchanged() throws Exception {
        StaticListableBeanFactory empty = new StaticListableBeanFactory();
        TraceHeaderFilter filter = new TraceHeaderFilter(
                empty.getBeanProvider(io.micrometer.tracing.Tracer.class),
                empty.getBeanProvider(io.micrometer.tracing.propagation.Propagator.class));
        MockHttpServletRequest req = new MockHttpServletRequest("GET", "/api/positions");
        MockFilterChain chain = new MockFilterChain();
        filter.doFilter(req, new MockHttpServletResponse(), chain);
        assertSame(req, chain.getRequest());
    }
}
