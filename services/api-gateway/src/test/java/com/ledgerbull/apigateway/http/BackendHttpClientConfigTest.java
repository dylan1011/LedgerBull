package com.ledgerbull.apigateway.http;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;
import org.springframework.http.client.HttpComponentsClientHttpRequestFactory;

class BackendHttpClientConfigTest {

    @Test
    void gatewayCallsBackendsWithTheTunedApacheClient() {
        var factory = new BackendHttpClientConfig().clientHttpRequestFactoryBuilder().build();
        assertThat(factory).isInstanceOf(HttpComponentsClientHttpRequestFactory.class);
    }

    @Test
    void poolIsLargeEnoughThatOrdersDoNotQueueBehindSlowCalls() {
        assertThat(BackendHttpClientConfig.MAX_PER_BACKEND).isGreaterThanOrEqualTo(50);
        assertThat(BackendHttpClientConfig.MAX_TOTAL).isGreaterThanOrEqualTo(BackendHttpClientConfig.MAX_PER_BACKEND);
    }
}
