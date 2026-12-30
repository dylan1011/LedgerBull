package com.ledgerbull.apigateway.http;

import org.apache.hc.client5.http.impl.classic.HttpClientBuilder;
import org.apache.hc.client5.http.impl.io.PoolingHttpClientConnectionManagerBuilder;
import org.springframework.boot.http.client.ClientHttpRequestFactoryBuilder;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

/**
 * Phase 11 (found with Tempo traces during the chaos drills): the HTTP client the gateway uses to
 * call the backends.
 *
 * <ul>
 *   <li>No automatic retries. The default Apache client retried GETs that got a 503 after waiting
 *       out {@code Retry-After}: 3 s answer + 5 s wait + 3 s again = 11 s for one position read.</li>
 *   <li>A pool of 100 connections per backend (200 in all) instead of 5. While execution answered
 *       slowly, orders queued for 10 s and more for one of the 5 connections.</li>
 * </ul>
 * Timeouts stay in {@code spring.http.client.*} (connect 2 s, read 15 s).
 */
@Configuration
public class BackendHttpClientConfig {

    static final int MAX_PER_BACKEND = 100;
    static final int MAX_TOTAL = 200;

    @Bean
    ClientHttpRequestFactoryBuilder<?> clientHttpRequestFactoryBuilder() {
        return ClientHttpRequestFactoryBuilder.httpComponents()
                .withHttpClientCustomizer(HttpClientBuilder::disableAutomaticRetries)
                .withConnectionManagerCustomizer(BackendHttpClientConfig::pool);
    }

    static void pool(PoolingHttpClientConnectionManagerBuilder builder) {
        builder.setMaxConnPerRoute(MAX_PER_BACKEND).setMaxConnTotal(MAX_TOTAL);
    }
}
