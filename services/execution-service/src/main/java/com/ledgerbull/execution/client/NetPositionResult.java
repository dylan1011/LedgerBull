package com.ledgerbull.execution.client;

/**
 * Outcome of a position + kill-state lookup. Distinguishes a known zero from "could not decide"
 * so callers can fail closed without treating fetch failures as flat.
 */
public sealed interface NetPositionResult {

    /**
     * @param killed true when position-service reports risk_status=KILLED (loss-limit kill switch)
     */
    record Available(long netQuantity, boolean killed, String killReason) implements NetPositionResult {}

    record Unavailable(String detail) implements NetPositionResult {}

    static NetPositionResult available(long netQuantity, boolean killed, String killReason) {
        return new Available(netQuantity, killed, killReason == null ? "" : killReason);
    }

    static NetPositionResult available(long netQuantity) {
        return available(netQuantity, false, "");
    }

    static NetPositionResult unavailable(String detail) {
        return new Unavailable(detail == null ? "unavailable" : detail);
    }

    default boolean isAvailable() {
        return this instanceof Available;
    }
}
