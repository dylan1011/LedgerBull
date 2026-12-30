package com.ledgerbull.position.config;

import java.time.Duration;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.http.client.SimpleClientHttpRequestFactory;
import org.springframework.web.client.RestClient;

@Configuration
public class RestClientConfig {

    private static final Duration CONNECT_TIMEOUT = Duration.ofSeconds(5);
    private static final Duration READ_TIMEOUT = Duration.ofSeconds(30);

    @Bean
    RestClient executionRestClient(
            ExecutionProperties executionProperties,
            @Value("${ledgerbull.security.internal-token:}") String internalToken,
            ObjectProvider<RestClient.Builder> builders) {
        SimpleClientHttpRequestFactory requestFactory = new SimpleClientHttpRequestFactory();
        requestFactory.setConnectTimeout(CONNECT_TIMEOUT);
        requestFactory.setReadTimeout(READ_TIMEOUT);

        // Phase 10: Boot's builder records http.client.requests and sends traceparent downstream.
        return builders.getIfAvailable(RestClient::builder)
                .baseUrl(executionProperties.baseUrl())
                .requestFactory(requestFactory)
                .defaultHeader(InternalTokenFilter.HEADER, internalToken == null ? "" : internalToken)
                .build();
    }
}
