package com.ledgerbull.execution.web.dto;

/**
 * New-order request. {@code source} is optional: MANUAL (default) or STRATEGY.
 */
public record OrderRequest(
        String order_id,
        String symbol,
        String side,
        String type,
        Double price,
        Long quantity,
        String source) {

    /** Same request without a source; the order is treated as MANUAL. */
    public OrderRequest(
            String order_id, String symbol, String side, String type, Double price, Long quantity) {
        this(order_id, symbol, side, type, price, quantity, null);
    }
}
