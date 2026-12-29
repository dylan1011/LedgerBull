package com.ledgerbull.position.client.dto;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;

/**
 * One trade record from execution's bulk read {@code GET /api/execution/fills}. {@code id} is
 * execution's own fill id (the exact idempotency key); {@code taker_side} is the crossing side.
 */
@JsonIgnoreProperties(ignoreUnknown = true)
public record ExecutionIngestFill(
        long id,
        String taker_order_id,
        String maker_order_id,
        String symbol,
        double price,
        long quantity,
        String taker_side,
        String created_at) {
}
