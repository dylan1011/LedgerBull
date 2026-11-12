package com.ledgerbull.position.web.dto;

/** Body for {@code POST /api/positions/{symbol}/risk/reset}. Requires {@code confirm: true}. */
public record RiskResetRequest(Boolean confirm) {
}
