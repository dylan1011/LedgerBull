package com.ledgerbull.execution.metrics;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.ledgerbull.execution.client.MatchingEngineClient;
import com.ledgerbull.execution.resilience.Breakers;
import com.ledgerbull.execution.resilience.ResilienceProperties;
import com.ledgerbull.execution.web.error.EngineUnavailableException;
import io.github.resilience4j.circuitbreaker.CircuitBreaker;
import io.grpc.Status;
import io.grpc.StatusRuntimeException;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.Metrics;
import io.micrometer.core.instrument.Timer;
import io.micrometer.core.instrument.observation.DefaultMeterObservationHandler;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import io.micrometer.observation.ObservationRegistry;
import java.util.List;
import java.util.concurrent.TimeUnit;
import ledgerbull.api.MatchingEngineGrpc;
import ledgerbull.api.MatchingEngineOuterClass;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/** Phase 10: order outcome counters, breaker gauges and the engine call timer. */
class ObservabilityMetricsTest {

    private final SimpleMeterRegistry registry = new SimpleMeterRegistry();

    @BeforeEach
    void addRegistry() {
        Metrics.globalRegistry.add(registry);
    }

    @AfterEach
    void removeRegistry() {
        Metrics.globalRegistry.remove(registry);
    }

    @Test
    void rejectReasonsMapToAFewFixedLabels() {
        assertEquals("kill_switch", OrderMetrics.reasonGroup("symbol BTC-USD halted: loss limit breached"));
        assertEquals("position_unavailable", OrderMetrics.reasonGroup("position data unavailable (fail-closed)"));
        assertEquals("price_unavailable", OrderMetrics.reasonGroup("market price unavailable (fail-closed)"));
        assertEquals("size_limit", OrderMetrics.reasonGroup("order quantity 1001 exceeds max 1000"));
        assertEquals("notional_limit", OrderMetrics.reasonGroup("order notional 1,000,000.00 exceeds max 250000"));
        assertEquals("position_limit", OrderMetrics.reasonGroup("projected position 12 exceeds max 10"));
        assertEquals("circuit_open", OrderMetrics.reasonGroup("matching engine circuit open (failing fast, retry later)"));
        assertEquals("engine_unavailable", OrderMetrics.reasonGroup("matching engine unreachable"));
        assertEquals("other", OrderMetrics.reasonGroup("something new"));
        assertEquals("other", OrderMetrics.reasonGroup(null));
    }

    @Test
    void outcomesAreCountedWithSourceAndReason() {
        OrderMetrics.accepted("STRATEGY");
        OrderMetrics.rejected("order quantity 1001 exceeds max 1000", null);
        OrderMetrics.rejected("order quantity 5000 exceeds max 1000", "MANUAL");
        OrderMetrics.unknown("MANUAL");
        assertEquals(1.0, registry.get(OrderMetrics.NAME).tags("result", "accepted", "source", "STRATEGY").counter().count());
        assertEquals(2.0, registry.get(OrderMetrics.NAME).tags("result", "rejected", "reason", "size_limit", "source", "MANUAL")
                .counter().count());
        assertEquals(1.0, registry.get(OrderMetrics.NAME).tags("result", "unknown").counter().count());
    }

    @Test
    void breakerStateGaugeFollowsTheBreaker() {
        CircuitBreaker breaker = Breakers.create("positionService", new Breakers.Settings(4, 2, 50f, 60, 1), t -> true);
        MeterRegistry meters = new SimpleMeterRegistry();
        new BreakerMetrics(List.of(breaker)).bindTo(meters);
        assertEquals(0.0, meters.get("ledgerbull.breaker.state").tag("name", "positionService").gauge().value());
        breaker.transitionToOpenState();
        assertEquals(1.0, meters.get("ledgerbull.breaker.state").tag("name", "positionService").gauge().value());
        breaker.transitionToHalfOpenState();
        assertEquals(2.0, meters.get("ledgerbull.breaker.state").tag("name", "positionService").gauge().value());
    }

    @Test
    void engineCallsAreTimedPerMethodIncludingFailures() {
        MatchingEngineGrpc.MatchingEngineBlockingStub stub = mock(MatchingEngineGrpc.MatchingEngineBlockingStub.class);
        when(stub.withDeadlineAfter(anyLong(), any(TimeUnit.class))).thenReturn(stub);
        when(stub.queryBook(any())).thenReturn(MatchingEngineOuterClass.BookQueryResponse.getDefaultInstance());
        when(stub.cancelOrder(any())).thenThrow(new StatusRuntimeException(Status.UNAVAILABLE));
        CircuitBreaker breaker = Breakers.create("matchingEngine", new Breakers.Settings(10, 10, 50f, 60, 1),
                t -> t instanceof EngineUnavailableException);
        MatchingEngineClient client = new MatchingEngineClient(stub, breaker, new ResilienceProperties(750, null, null));
        SimpleMeterRegistry meters = new SimpleMeterRegistry();
        ObservationRegistry observations = ObservationRegistry.create();
        observations.observationConfig().observationHandler(new DefaultMeterObservationHandler(meters));
        client.setObservationRegistry(observations);

        client.queryBook("BTC-USD");
        assertThrows(EngineUnavailableException.class, () -> client.cancelOrder("1"));

        Timer ok = meters.get("ledgerbull.engine.call").tags("method", "QueryBook", "error", "none").timer();
        assertEquals(1, ok.count());
        Timer failed = meters.get("ledgerbull.engine.call").tag("method", "CancelOrder").timer();
        assertNotNull(failed);
        assertEquals(1, failed.count());
        assertEquals("EngineUnavailableException", failed.getId().getTag("error"));
    }
}
