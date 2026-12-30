package com.ledgerbull.apigateway.observability;

import io.micrometer.tracing.TraceContext;
import io.micrometer.tracing.Tracer;
import io.micrometer.tracing.propagation.Propagator;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletRequestWrapper;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.util.Collections;
import java.util.Enumeration;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.web.filter.OncePerRequestFilter;

/**
 * Phase 10: the gateway forwards the caller's headers to the backend. This filter replaces any
 * incoming trace headers (W3C {@code traceparent}/{@code tracestate}) with the gateway's own
 * current span, so the backend's span is a child of the gateway's span and one request is one
 * trace, even when the proxy's HTTP client is not instrumented.
 */
public class TraceHeaderFilter extends OncePerRequestFilter {

    private final ObjectProvider<Tracer> tracer;
    private final ObjectProvider<Propagator> propagator;

    /** Looked up per request: without tracing on the classpath (or in tests) requests pass as-is. */
    public TraceHeaderFilter(ObjectProvider<Tracer> tracer, ObjectProvider<Propagator> propagator) {
        this.tracer = tracer;
        this.propagator = propagator;
    }

    @Override
    protected boolean shouldNotFilter(HttpServletRequest request) {
        return !request.getRequestURI().startsWith("/api/");
    }

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain)
            throws ServletException, IOException {
        Tracer t = tracer.getIfAvailable();
        Propagator p = propagator.getIfAvailable();
        TraceContext context = t == null ? null : t.currentTraceContext().context();
        if (context == null || p == null) {
            chain.doFilter(request, response);
            return;
        }
        Map<String, String> headers = new LinkedHashMap<>();
        p.inject(context, headers, Map::put);
        chain.doFilter(new TraceHeadersRequest(request, headers), response);
    }

    static final class TraceHeadersRequest extends HttpServletRequestWrapper {

        private final Map<String, String> trace;

        TraceHeadersRequest(HttpServletRequest request, Map<String, String> trace) {
            super(request);
            Map<String, String> lower = new LinkedHashMap<>();
            trace.forEach((k, v) -> lower.put(k.toLowerCase(Locale.ROOT), v));
            this.trace = lower;
        }

        @Override
        public String getHeader(String name) {
            String v = trace.get(name.toLowerCase(Locale.ROOT));
            return v != null ? v : super.getHeader(name);
        }

        @Override
        public Enumeration<String> getHeaders(String name) {
            String v = trace.get(name.toLowerCase(Locale.ROOT));
            return v != null ? Collections.enumeration(Collections.singletonList(v)) : super.getHeaders(name);
        }

        @Override
        public Enumeration<String> getHeaderNames() {
            Set<String> names = new LinkedHashSet<>();
            for (Enumeration<String> e = super.getHeaderNames(); e.hasMoreElements(); ) {
                String n = e.nextElement();
                if (!trace.containsKey(n.toLowerCase(Locale.ROOT))) {
                    names.add(n);
                }
            }
            names.addAll(trace.keySet());
            return Collections.enumeration(names);
        }
    }
}
