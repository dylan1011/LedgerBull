package com.ledgerbull.position.risk;

import com.ledgerbull.position.config.RiskProperties;
import com.ledgerbull.position.entity.RiskEventEntity;
import com.ledgerbull.position.money.Money;
import com.ledgerbull.position.repository.RiskEventRepository;
import com.ledgerbull.position.service.SymbolRiskStatusService;
import io.micrometer.core.instrument.Metrics;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Post-trade risk detection (Phase 5E) + kill-switch trip on LOSS_BREACH (Phase 5F).
 * Reads settled net position / realized PnL after recompute, persists durable risk events,
 * and marks the symbol KILLED when loss limit is breached. Never throws to the caller.
 *
 * <p>Idempotency / no-spam for events: record a new event only when the symbol
 * <em>transitions into</em> breach, or when an ongoing breach <em>materially worsens</em>.
 * Kill-state is set whenever loss is currently breached (idempotent if already KILLED).
 *
 * <p>Transaction isolation: each evaluation runs in its own {@code REQUIRES_NEW} transaction.
 * The caller (recompute) is itself transactional, and a swallowed exception from a nested
 * {@code @Transactional} call would otherwise mark the caller's transaction rollback-only and
 * surface as {@code UnexpectedRollbackException} at commit. Isolating the evaluation means a
 * risk-event or kill-state failure is logged and dropped without poisoning the recompute, and
 * a successful kill-state write is durable even if the recompute later fails.
 */
@Component
public class PostTradeRiskMonitor {

    private static final Logger log = LoggerFactory.getLogger(PostTradeRiskMonitor.class);

    public static final String TYPE_POSITION_BREACH = "POSITION_BREACH";
    public static final String TYPE_LOSS_BREACH = "LOSS_BREACH";
    public static final String SEVERITY_BREACH = "BREACH";

    private final RiskProperties limits;
    private final RiskEventRepository riskEventRepository;
    private final SymbolRiskStatusService symbolRiskStatusService;
    private final TransactionTemplate isolatedTx;
    /** Phase 12: null means the whole history counts (the old behaviour, kept for unit tests). */
    private final DailyLossWindow lossWindow;

    /**
     * key = symbol|eventType → currently considered in-breach from last evaluation.
     *
     * <p>Single-instance assumption: these maps are per-JVM, not shared/replicated. Running
     * position-service as more than one instance would let each replica track breach state
     * independently, causing duplicate or missed no-spam suppression across replicas.
     */
    private final Map<String, Boolean> inBreachByKey = new ConcurrentHashMap<>();
    private final Map<String, Long> lastObservedByKey = new ConcurrentHashMap<>();

    public PostTradeRiskMonitor(
            RiskProperties limits,
            RiskEventRepository riskEventRepository,
            SymbolRiskStatusService symbolRiskStatusService,
            PlatformTransactionManager transactionManager) {
        this(limits, riskEventRepository, symbolRiskStatusService, transactionManager, null);
    }

    @Autowired
    public PostTradeRiskMonitor(
            RiskProperties limits,
            RiskEventRepository riskEventRepository,
            SymbolRiskStatusService symbolRiskStatusService,
            PlatformTransactionManager transactionManager,
            DailyLossWindow lossWindow) {
        this.lossWindow = lossWindow;
        this.limits = limits;
        this.riskEventRepository = riskEventRepository;
        this.symbolRiskStatusService = symbolRiskStatusService;
        this.isolatedTx = new TransactionTemplate(transactionManager);
        this.isolatedTx.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
    }

    /**
     * Evaluate settled state for {@code symbol}. Safe to call from the recompute path;
     * failures are logged only and never affect the caller's transaction.
     */
    public void evaluateAfterFill(String symbol, long netPosition, long realizedPnlTicks) {
        if (symbol == null || symbol.isBlank()) {
            return;
        }
        String sym = symbol.trim();
        try {
            isolatedTx.executeWithoutResult(status -> {
                evaluatePosition(sym, netPosition);
                evaluateLoss(sym, realizedPnlTicks);
            });
        } catch (RuntimeException ex) {
            log.error("Post-trade risk evaluation failed for {}: {}", sym, ex.getMessage(), ex);
        }
    }

    private void evaluatePosition(String symbol, long netPosition) {
        long limit = limits.maxNetPositionPerSymbol();
        boolean breached = Math.abs(netPosition) > limit;
        String key = key(symbol, TYPE_POSITION_BREACH);
        ensureSeeded(key, symbol, TYPE_POSITION_BREACH);

        boolean was = inBreachByKey.getOrDefault(key, false);
        if (breached && (!was || materiallyWorse(key, Math.abs(netPosition), limit))) {
            persist(
                    symbol,
                    TYPE_POSITION_BREACH,
                    netPosition,
                    limit,
                    "abs(net position " + netPosition + ") exceeds max " + limit);
        }
        inBreachByKey.put(key, breached);
        if (breached) {
            lastObservedByKey.put(key, Math.abs(netPosition));
        } else {
            lastObservedByKey.remove(key);
        }
    }

    private void evaluateLoss(String symbol, long totalRealizedPnlTicks) {
        // Phase 12: by default only today's realized PnL (UTC) counts against the limit.
        boolean daily = lossWindow != null && lossWindow.isDaily();
        long realizedPnlTicks = lossWindow == null ? totalRealizedPnlTicks : lossWindow.windowPnl(symbol, totalRealizedPnlTicks);
        String scope = daily ? "today's realized pnl " : "realized pnl ";
        long limitUsd = limits.maxRealizedLossUsd();
        long limitTicks = Money.toTicks((double) limitUsd);
        // Loss breach: realized PnL more negative than -threshold (ticks).
        boolean breached = realizedPnlTicks < -limitTicks;
        String key = key(symbol, TYPE_LOSS_BREACH);
        ensureSeeded(key, symbol, TYPE_LOSS_BREACH);

        boolean was = inBreachByKey.getOrDefault(key, false);
        long lossMagnitude = breached ? -realizedPnlTicks : 0L;
        if (breached && (!was || materiallyWorse(key, lossMagnitude, limitTicks))) {
            String detail =
                    scope
                            + Money.toHuman(realizedPnlTicks)
                            + " exceeds max loss "
                            + limitUsd
                            + (daily ? " USD per day" : " USD");
            persist(symbol, TYPE_LOSS_BREACH, realizedPnlTicks, limitTicks, detail);
        }
        // Phase 5F: whenever loss is currently breached, ensure kill-switch is tripped
        // (idempotent if already KILLED). Does not auto-clear when loss recovers.
        if (breached) {
            symbolRiskStatusService.tripKill(
                    symbol,
                    "loss limit breached (" + scope
                            + Money.toHuman(realizedPnlTicks)
                            + ", max loss "
                            + limitUsd
                            + (daily ? " USD per day)" : " USD)"));
        }
        inBreachByKey.put(key, breached);
        if (breached) {
            lastObservedByKey.put(key, lossMagnitude);
        } else {
            lastObservedByKey.remove(key);
        }
    }

    /**
     * Seed in-breach from DB so a service restart does not re-insert the same open breach.
     */
    private void ensureSeeded(String key, String symbol, String eventType) {
        if (inBreachByKey.containsKey(key)) {
            return;
        }
        riskEventRepository
                .findTopBySymbolAndEventTypeOrderByCreatedAtDesc(symbol, eventType)
                .ifPresentOrElse(
                        latest -> {
                            inBreachByKey.put(key, true);
                            lastObservedByKey.put(key, Math.abs(latest.getObservedValue()));
                        },
                        () -> inBreachByKey.put(key, false));
    }

    private boolean materiallyWorse(String key, long currentMagnitude, long limit) {
        Long previous = lastObservedByKey.get(key);
        if (previous == null) {
            return true;
        }
        long threshold = Math.max(1L, limit / 10L); // 10% of limit
        return currentMagnitude >= previous + threshold;
    }

    private void persist(String symbol, String eventType, long observed, long limit, String detail) {
        RiskEventEntity event = new RiskEventEntity();
        event.setSymbol(symbol);
        event.setEventType(eventType);
        event.setSeverity(SEVERITY_BREACH);
        event.setObservedValue(observed);
        event.setLimitValue(limit);
        event.setDetail(detail);
        riskEventRepository.save(event);
        log.warn("Risk event recorded: {} {} observed={} limit={} — {}", eventType, symbol, observed, limit, detail);
        Metrics.counter("ledgerbull.risk.events", "type", eventType, "symbol", symbol).increment();
    }

    private static String key(String symbol, String eventType) {
        return symbol + "|" + eventType;
    }
}
