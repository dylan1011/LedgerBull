package com.ledgerbull.position.service;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Component;

/**
 * Runs one full recompute when the service is ready.
 *
 * <p>Why: the post-trade monitor (5E/5F) only evaluates settled state inside {@code recompute},
 * and recompute is otherwise triggered only by <em>new</em> fills. Without this, a position that
 * is already in breach when the service starts (or after a risk-limit change) is never evaluated
 * until the next trade — so no POSITION_BREACH/LOSS_BREACH row and no kill-switch trip. Recompute
 * is a full idempotent replay, so running it at startup is safe.
 */
@Component
public class StartupRecompute {

    private static final Logger log = LoggerFactory.getLogger(StartupRecompute.class);

    private final PositionService positionService;

    public StartupRecompute(PositionService positionService) {
        this.positionService = positionService;
    }

    @EventListener(ApplicationReadyEvent.class)
    public void recomputeOnStartup() {
        try {
            var result = positionService.recomputePositions();
            log.info("Startup recompute evaluated {} symbol(s) against current risk limits", result.symbols_updated());
        } catch (RuntimeException ex) {
            log.warn("Startup recompute failed (will run on next ingest): {}", ex.getMessage());
        }
    }
}
