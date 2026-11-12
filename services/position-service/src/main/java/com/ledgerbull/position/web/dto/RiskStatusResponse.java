package com.ledgerbull.position.web.dto;

public record RiskStatusResponse(
        String symbol, String status, String reason, String tripped_at, String reset_at) {
}
