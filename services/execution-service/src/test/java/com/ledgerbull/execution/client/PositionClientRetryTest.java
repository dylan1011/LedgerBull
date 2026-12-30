package com.ledgerbull.execution.client;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;

/** Phase 11: a slow position-service failure is not retried, so fail-closed stays fast. */
class PositionClientRetryTest {

    @Test
    void quickFailureIsRetried() {
        // connection refused or an instant 503: a retry can help and costs almost nothing
        assertThat(PositionClient.worthRetrying(15, 2000)).isTrue();
    }

    @Test
    void slowFailureIsNotRetried() {
        // the attempt hit the 2 s read timeout: two more would make the answer take about 6 s
        assertThat(PositionClient.worthRetrying(2010, 2000)).isFalse();
        assertThat(PositionClient.worthRetrying(1000, 2000)).isFalse();
    }
}
