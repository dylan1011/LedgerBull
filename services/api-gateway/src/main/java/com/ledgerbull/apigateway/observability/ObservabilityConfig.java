package com.ledgerbull.apigateway.observability;

import io.micrometer.tracing.Tracer;
import io.micrometer.tracing.propagation.Propagator;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.boot.autoconfigure.security.SecurityProperties;
import org.springframework.boot.web.servlet.FilterRegistrationBean;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

@Configuration
public class ObservabilityConfig {

    /** After security and identity headers, before the backend breaker and the proxy call. */
    @Bean
    FilterRegistrationBean<TraceHeaderFilter> traceHeaderFilter(
            ObjectProvider<Tracer> tracer, ObjectProvider<Propagator> propagator) {
        FilterRegistrationBean<TraceHeaderFilter> reg =
                new FilterRegistrationBean<>(new TraceHeaderFilter(tracer, propagator));
        reg.setOrder(SecurityProperties.DEFAULT_FILTER_ORDER + 25);
        return reg;
    }
}
