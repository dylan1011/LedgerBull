package com.ledgerbull.position.risk;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.ledgerbull.position.entity.SymbolRiskStatusEntity;
import com.ledgerbull.position.repository.SymbolRiskStatusRepository;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.junit.jupiter.api.Test;

/** Phase 10: halted-symbols gauge, and it reports -1 instead of failing when the DB is down. */
class RiskMetricsTest {

    @Test
    void gaugeCountsKilledSymbolsAndSurvivesDatabaseErrors() {
        SymbolRiskStatusRepository repo = mock(SymbolRiskStatusRepository.class);
        when(repo.countByStatus(SymbolRiskStatusEntity.STATUS_KILLED)).thenReturn(2L).thenThrow(new IllegalStateException("db down"));
        SimpleMeterRegistry meters = new SimpleMeterRegistry();
        new RiskMetrics(repo).bindTo(meters);
        assertEquals(2.0, meters.get("ledgerbull.risk.symbols.killed").gauge().value());
        assertEquals(-1.0, meters.get("ledgerbull.risk.symbols.killed").gauge().value());
    }
}
