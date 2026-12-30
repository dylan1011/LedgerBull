package com.ledgerbull.position.risk;

import com.ledgerbull.position.entity.SymbolRiskStatusEntity;
import com.ledgerbull.position.repository.SymbolRiskStatusRepository;
import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.binder.MeterBinder;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;

/**
 * Phase 10: {@code ledgerbull_risk_symbols_killed} = symbols whose kill switch is on now. Read
 * from the database at scrape time (one small COUNT query every scrape). If the database is
 * down the gauge reports -1 instead of failing the whole scrape.
 */
@Component
public class RiskMetrics implements MeterBinder {

    private static final Logger log = LoggerFactory.getLogger(RiskMetrics.class);

    private final SymbolRiskStatusRepository statuses;

    public RiskMetrics(SymbolRiskStatusRepository statuses) {
        this.statuses = statuses;
    }

    double killedSymbols() {
        try {
            return statuses.countByStatus(SymbolRiskStatusEntity.STATUS_KILLED);
        } catch (RuntimeException ex) {
            log.debug("could not count killed symbols: {}", ex.toString());
            return -1;
        }
    }

    @Override
    public void bindTo(MeterRegistry registry) {
        Gauge.builder("ledgerbull.risk.symbols.killed", this, RiskMetrics::killedSymbols)
                .description("Symbols halted by the kill switch right now (-1 if the database is unreachable)")
                .register(registry);
    }
}
