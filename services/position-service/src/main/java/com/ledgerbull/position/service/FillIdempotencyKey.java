package com.ledgerbull.position.service;

/**
 * Idempotency keys for trade records ingested from execution.
 *
 * <p>Since Phase 7 the key is execution's own fill id ({@code fill:<id>}), so two trade records
 * with the same taker, maker, price and quantity stay two records. The old composite key
 * ({@code composite:...}) is still built so rows saved before Phase 7 can be upgraded in place
 * instead of being counted twice.
 */
public final class FillIdempotencyKey {

    private static final String FILL_PREFIX = "fill:";
    private static final String COMPOSITE_PREFIX = "composite:";

    private FillIdempotencyKey() {
    }

    public static String fromExecutionFillId(long executionFillId) {
        return FILL_PREFIX + executionFillId;
    }

    /** Pre-Phase 7 key. Only used to find and upgrade legacy rows. */
    public static String fromComposite(
            String takerOrderId,
            String makerOrderId,
            String symbol,
            long fillPriceTicks,
            long fillQuantity) {
        return COMPOSITE_PREFIX
                + takerOrderId
                + "|"
                + makerOrderId
                + "|"
                + symbol
                + "|"
                + fillPriceTicks
                + "|"
                + fillQuantity;
    }
}
