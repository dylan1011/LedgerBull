package com.ledgerbull.marketdata.service;

import com.ledgerbull.marketdata.config.MarketDataProperties;
import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.binder.MeterBinder;
import java.util.List;
import org.springframework.stereotype.Component;

/** Phase 10: {@code ledgerbull_marketdata_last_tick_age_seconds{symbol}}, one gauge per symbol. */
@Component
public class MarketDataMetrics implements MeterBinder {

    private final MarketTickService ticks;
    private final List<String> symbols;

    public MarketDataMetrics(MarketTickService ticks, MarketDataProperties properties) {
        this.ticks = ticks;
        this.symbols = List.copyOf(properties.getSymbols());
    }

    @Override
    public void bindTo(MeterRegistry registry) {
        for (String symbol : symbols) {
            Gauge.builder("ledgerbull.marketdata.last.tick.age", ticks, t -> t.lastTickAgeSeconds(symbol))
                    .description("Seconds since the last price tick (-1 before the first one)")
                    .baseUnit("seconds")
                    .tag("symbol", symbol)
                    .register(registry);
        }
    }
}
