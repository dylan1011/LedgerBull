package com.ledgerbull.auth.config;

import java.nio.charset.StandardCharsets;
import org.springframework.boot.context.properties.ConfigurationProperties;

/**
 * Auth settings. The JWT secret is shared with the API gateway (which verifies tokens) and
 * must be at least 32 bytes for HS256. Startup fails if it is shorter.
 */
@ConfigurationProperties(prefix = "ledgerbull.auth")
public record AuthProperties(
        String jwtSecret,
        String issuer,
        long tokenTtlMinutes,
        String adminUsername,
        String adminPassword,
        boolean allowRegistration) {

    public static final int MIN_SECRET_BYTES = 32;

    public AuthProperties {
        if (jwtSecret == null || jwtSecret.getBytes(StandardCharsets.UTF_8).length < MIN_SECRET_BYTES) {
            throw new IllegalStateException("JWT_SECRET must be at least " + MIN_SECRET_BYTES + " bytes");
        }
        if (issuer == null || issuer.isBlank()) {
            issuer = "ledgerbull-auth";
        }
        if (tokenTtlMinutes <= 0) {
            tokenTtlMinutes = 60;
        }
    }
}
