package com.ledgerbull.position.config;

import org.springframework.boot.context.properties.ConfigurationProperties;

/**
 * Post-trade risk limits (Phase 5E/5F). Same {@code ledgerbull.risk} names/semantics as
 * execution-service; only the limits needed for position + realized-loss monitoring.
 *
 * @param adminToken optional shared secret required (header {@code X-Risk-Admin-Token}) to
 *     reset the kill switch. Blank/unset = reset is open (local dev); a WARN is logged at
 *     startup. Full authn/authz is Phase 8.
 */
@ConfigurationProperties(prefix = "ledgerbull.risk")
public record RiskProperties(long maxNetPositionPerSymbol, long maxRealizedLossUsd, String adminToken) {

    public boolean adminTokenConfigured() {
        return adminToken != null && !adminToken.isBlank();
    }
}
