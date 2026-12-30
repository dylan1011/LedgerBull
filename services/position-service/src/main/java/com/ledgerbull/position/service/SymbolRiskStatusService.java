package com.ledgerbull.position.service;

import com.ledgerbull.position.entity.RiskEventEntity;
import com.ledgerbull.position.entity.SymbolRiskStatusEntity;
import com.ledgerbull.position.repository.RiskEventRepository;
import com.ledgerbull.position.repository.SymbolRiskStatusRepository;
import io.micrometer.core.instrument.Metrics;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Per-symbol kill-switch (Phase 5F). Tripped on LOSS_BREACH; cleared only by deliberate manual reset.
 */
@Service
public class SymbolRiskStatusService {

    private static final Logger log = LoggerFactory.getLogger(SymbolRiskStatusService.class);

    public static final String TYPE_KILL_RESET = "KILL_RESET";

    private final SymbolRiskStatusRepository statusRepository;
    private final RiskEventRepository riskEventRepository;

    public SymbolRiskStatusService(
            SymbolRiskStatusRepository statusRepository, RiskEventRepository riskEventRepository) {
        this.statusRepository = statusRepository;
        this.riskEventRepository = riskEventRepository;
    }

    /** ACTIVE if no row yet. */
    public SymbolRiskStatusEntity getOrDefaultActive(String symbol) {
        String sym = symbol.trim();
        return statusRepository.findById(sym).orElseGet(() -> {
            SymbolRiskStatusEntity fresh = new SymbolRiskStatusEntity();
            fresh.setSymbol(sym);
            fresh.setStatus(SymbolRiskStatusEntity.STATUS_ACTIVE);
            fresh.setReason(null);
            return fresh;
        });
    }

    /**
     * Mark symbol KILLED. Idempotent if already KILLED (does not rewrite timestamps/reason).
     */
    @Transactional
    public void tripKill(String symbol, String reason) {
        if (symbol == null || symbol.isBlank()) {
            return;
        }
        String sym = symbol.trim();
        SymbolRiskStatusEntity row = statusRepository.findById(sym).orElseGet(() -> {
            SymbolRiskStatusEntity created = new SymbolRiskStatusEntity();
            created.setSymbol(sym);
            return created;
        });
        if (row.isKilled()) {
            return;
        }
        OffsetDateTime now = OffsetDateTime.now(ZoneOffset.UTC);
        row.setStatus(SymbolRiskStatusEntity.STATUS_KILLED);
        row.setReason(reason == null ? "loss limit breached" : reason);
        row.setTrippedAt(now);
        row.setUpdatedAt(now);
        statusRepository.save(row);
        log.warn("Kill switch TRIPPED for {}: {}", sym, row.getReason());
        // Phase 10: ledgerbull_kill_switch_trips_total{symbol} (alert: KillSwitchTripped).
        Metrics.counter("ledgerbull.kill.switch.trips", "symbol", sym).increment();
    }

    /**
     * Clear kill-state back to ACTIVE and record a KILL_RESET audit event.
     *
     * <p>Idempotent: resetting a symbol that is not KILLED is a no-op — nothing is written and
     * no audit event is recorded, so repeated or accidental resets never fabricate history.
     *
     * @return current status row (ACTIVE after this call)
     */
    @Transactional
    public SymbolRiskStatusEntity resetKill(String symbol) {
        String sym = symbol.trim();
        SymbolRiskStatusEntity row = getOrDefaultActive(sym);
        if (!row.isKilled()) {
            log.info("Kill switch reset requested for {} but it is already {}; no-op", sym, row.getStatus());
            return row;
        }

        OffsetDateTime now = OffsetDateTime.now(ZoneOffset.UTC);
        String previous = row.getStatus();
        row.setStatus(SymbolRiskStatusEntity.STATUS_ACTIVE);
        row.setReason(null);
        row.setResetAt(now);
        row.setUpdatedAt(now);
        statusRepository.save(row);

        RiskEventEntity audit = new RiskEventEntity();
        audit.setSymbol(sym);
        audit.setEventType(TYPE_KILL_RESET);
        audit.setSeverity("INFO");
        audit.setObservedValue(0L);
        audit.setLimitValue(0L);
        audit.setDetail("manual kill-switch reset (was " + previous + ")");
        riskEventRepository.save(audit);

        log.info("Kill switch RESET for {} (was {})", sym, previous);
        Metrics.counter("ledgerbull.kill.switch.resets", "symbol", sym).increment();
        return row;
    }
}
