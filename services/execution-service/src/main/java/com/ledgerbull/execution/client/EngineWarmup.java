package com.ledgerbull.execution.client;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Component;

/**
 * Phase 11: warm the two calls every order makes, right after start-up, before real orders come.
 *
 * <ul>
 *   <li>Engine: the gRPC channel (TCP + mTLS handshake) is lazy; on a cold JVM the first call took
 *       longer than the 2 s deadline, so the first order after a restart went UNKNOWN.</li>
 *   <li>Position check: the first read of a cold position-service took longer than the 2 s read
 *       timeout, so the first order was rejected fail-closed. position-service starts after
 *       execution, so this one is retried in the background for up to 2 minutes.</li>
 * </ul>
 * Warm-up calls skip the circuit breakers, so a service that is still starting cannot open a
 * breaker before the first real order. Failures are only logged; orders still fail closed.
 */
@Component
public class EngineWarmup {

    private static final Logger log = LoggerFactory.getLogger(EngineWarmup.class);
    private static final String SYMBOL = "BTC-USD";

    private final MatchingEngineClient engineClient;
    private final PositionClient positionClient;
    private final boolean enabled;

    public EngineWarmup(
            MatchingEngineClient engineClient,
            PositionClient positionClient,
            @Value("${ledgerbull.engine.warmup:true}") boolean enabled) {
        this.engineClient = engineClient;
        this.positionClient = positionClient;
        this.enabled = enabled;
    }

    @EventListener(ApplicationReadyEvent.class)
    public void warmUp() {
        if (!enabled) {
            return;
        }
        long t0 = System.currentTimeMillis();
        try {
            engineClient.queryBook(SYMBOL);
            log.info("engine connection ready in {} ms", System.currentTimeMillis() - t0);
        } catch (RuntimeException ex) {
            log.warn("engine warm-up failed after {} ms ({}); first orders may be slower",
                    System.currentTimeMillis() - t0, ex.getClass().getSimpleName());
        }
        Thread warm = new Thread(this::warmPositionCheck, "position-warmup");
        warm.setDaemon(true);
        warm.start();
    }

    private void warmPositionCheck() {
        long t0 = System.currentTimeMillis();
        while (System.currentTimeMillis() - t0 < 120_000L) {
            if (positionClient.warmUp(SYMBOL)) {
                log.info("position check ready in {} ms", System.currentTimeMillis() - t0);
                return;
            }
            try {
                Thread.sleep(2_000L);
            } catch (InterruptedException ex) {
                Thread.currentThread().interrupt();
                return;
            }
        }
        log.warn("position check warm-up gave up after 120 s; position-service not answering");
    }
}
