package com.ledgerbull.marketdata.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.Mockito.mock;

import com.ledgerbull.marketdata.config.MarketDataProperties;
import com.ledgerbull.marketdata.domain.MarketTick;
import com.ledgerbull.marketdata.repository.MarketTickRepository;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.data.redis.core.StringRedisTemplate;

/** Phase 10: the price-age gauge is -1 before any tick, then small right after one. */
class MarketDataMetricsTest {

    @Test
    void priceAgeIsMinusOneUntilTheFirstTickThenNearZero() {
        MarketTickService service = new MarketTickService(
                mock(StringRedisTemplate.class), mock(MarketTickRepository.class), mock(TickBatchWriter.class), 120);
        MarketDataProperties props = new MarketDataProperties();
        props.setSymbols(List.of("BTC-USD"));
        SimpleMeterRegistry meters = new SimpleMeterRegistry();
        new MarketDataMetrics(service, props).bindTo(meters);
        assertEquals(-1.0, meters.get("ledgerbull.marketdata.last.tick.age").tag("symbol", "BTC-USD").gauge().value());

        MarketTick tick = mock(MarketTick.class);
        org.mockito.Mockito.when(tick.getSymbol()).thenReturn("BTC-USD");
        service.ingest(tick);
        double age = meters.get("ledgerbull.marketdata.last.tick.age").tag("symbol", "BTC-USD").gauge().value();
        assertTrue(age >= 0 && age < 5, "age was " + age);
        service.shutdown();
    }
}
