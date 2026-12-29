package com.ledgerbull.execution.web.dto;

/**
 * One trade record for the bulk fills read. {@code id} is execution's own fill id, so readers can
 * use it as an exact idempotency key. {@code taker_side} is the side of the order that crossed.
 */
public record FillRecordResponse(
        long id,
        String taker_order_id,
        String maker_order_id,
        String symbol,
        double price,
        long quantity,
        String taker_side,
        String created_at) {
}
